import test, { after, before } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const { PGlite } = await import(
  process.env.PGLITE_MODULE
    ? pathToFileURL(process.env.PGLITE_MODULE).href
    : '@electric-sql/pglite'
);

const db = new PGlite();

const userA = '11111111-1111-4111-8111-111111111111';
const userB = '22222222-2222-4222-8222-222222222222';
const validHashA = 'a'.repeat(64);
const validHashB = 'b'.repeat(64);

before(async () => {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;

    create schema if not exists auth;
    create table auth.users (id uuid primary key, email text);
    create or replace function auth.uid() returns uuid
    language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    grant usage on schema auth to anon, authenticated, service_role;
    grant execute on function auth.uid() to anon, authenticated, service_role;
    insert into auth.users(id, email) values ('${userA}', 'a@example.test'), ('${userB}', 'b@example.test');

    create schema if not exists storage;
    create table storage.objects (id uuid primary key default gen_random_uuid(), owner uuid, owner_id text);

    create table public.user_profiles (id uuid primary key, is_admin boolean default false, is_platform_admin boolean default false);
    create table public.organizations (id uuid primary key, billing_owner_id uuid);
    create table public.organization_members (organization_id uuid, user_id uuid, role text);
    create table public.projects (id uuid primary key, user_id uuid, name text, organization_id uuid, tasks jsonb default '[]'::jsonb, registers jsonb default '{}'::jsonb, tracker jsonb default '[]'::jsonb, baseline jsonb default '{}'::jsonb, status_report jsonb default '{}'::jsonb);
    create table public.project_members (id uuid primary key, project_id uuid, user_id uuid, role text, invited_by_user_id uuid);
    create table public.project_member_invites (id uuid primary key, project_id uuid, member_email text, role text, invited_by_user_id uuid, revoked_at timestamptz, accepted_at timestamptz);
    create table public.finance_household_members (id uuid primary key, owner_user_id uuid, member_user_id uuid, member_email text, role text, accepted_at timestamptz, revoked_at timestamptz);
    create table public.manual_todos (id uuid primary key, project_id uuid, user_id uuid);
    create table public.task_board_columns (id uuid primary key, project_id uuid, user_id uuid);
    create table public.task_board_cards (id uuid primary key, project_id uuid, user_id uuid);
    create table public.task_card_checklists (id uuid primary key, project_id uuid, user_id uuid);
    create table public.task_card_checklist_items (id uuid primary key, project_id uuid, user_id uuid);
    create table public.time_entries (id uuid primary key, project_id uuid, user_id uuid);
    create table public.shopping_contributions (id uuid primary key, project_id uuid, user_id uuid);
    create table public.meal_library_meals (id uuid primary key, shopping_project_id uuid, user_id uuid);
    create table public.meal_plan_weeks (id uuid primary key, shopping_project_id uuid, user_id uuid);
    create table public.meal_plan_grocery_batches (id uuid primary key, shopping_project_id uuid, user_id uuid);
    create table public.baby_profiles (id uuid primary key, household_project_id uuid, user_id uuid);
    create table public.baby_feed_entries (id uuid primary key, household_project_id uuid, user_id uuid);
    create table public.baby_nappy_entries (id uuid primary key, household_project_id uuid, user_id uuid);
    create table public.baby_sleep_blocks (id uuid primary key, household_project_id uuid, user_id uuid);
    create table public.baby_weight_entries (id uuid primary key, household_project_id uuid, user_id uuid);
    create table public.habit_items (id uuid primary key, household_project_id uuid, user_id uuid);
    create table public.habit_entries (id uuid primary key, household_project_id uuid, user_id uuid);
    create table public.habit_reminders (id uuid primary key, household_project_id uuid, user_id uuid);

    grant usage on schema public to anon, authenticated, service_role;
  `);

  const sql = await readFile(
    new URL('../../supabase/migrations/20261220223000_add_personal_access_tokens.sql', import.meta.url),
    'utf8',
  );
  await db.exec(sql);
});

after(async () => {
  await db.close();
});

test('service_role enforces constraints and inserts valid hashed tokens', async () => {
  await db.exec('begin');
  try {
    await db.exec('set local role service_role');
    await db.query(
      `insert into public.personal_access_tokens (user_id, name, token_hash, token_prefix, scopes)
       values ($1, 'iPhone Siri', $2, 'pmw_pat_aaaaaaaa', array['tasks:write']),
              ($3, 'Claude MCP', $4, 'pmw_pat_bbbbbbbb', array['projects:read', 'tasks:read', 'tasks:write'])`,
      [userA, validHashA, userB, validHashB],
    );

    await db.exec('savepoint sp_bad_hash');
    await assert.rejects(
      () => db.query(
        `insert into public.personal_access_tokens (user_id, name, token_hash, token_prefix, scopes)
         values ($1, 'Bad hash', 'not-a-sha256', 'pmw_pat_cccccccc', array['tasks:write'])`,
        [userA],
      ),
    );
    await db.exec('rollback to savepoint sp_bad_hash');

    await db.exec('savepoint sp_bad_scope');
    await assert.rejects(
      () => db.query(
        `insert into public.personal_access_tokens (user_id, name, token_hash, token_prefix, scopes)
         values ($1, 'Bad scope', $2, 'pmw_pat_dddddddd', array['admin:all'])`,
        [userA, 'd'.repeat(64)],
      ),
    );
    await db.exec('rollback to savepoint sp_bad_scope');
    await db.exec('commit');
  } catch (err) {
    await db.exec('rollback');
    throw err;
  }
});

test('authenticated can only select own metadata columns (never token_hash) and cannot mutate directly', async () => {
  await db.exec('begin');
  try {
    await db.query("select set_config('request.jwt.claim.sub', $1, true)", [userA]);
    await db.exec('set local role authenticated');

    const own = await db.query(
      `select id, user_id, name, token_prefix, scopes, expires_at, last_used_at, revoked_at, created_at
       from public.personal_access_tokens`,
    );
    assert.equal(own.rows.length, 1);
    assert.equal(own.rows[0].name, 'iPhone Siri');

    await db.exec('savepoint sp_select_hash');
    await assert.rejects(
      () => db.query(`select token_hash from public.personal_access_tokens`),
      /permission denied/i,
    );
    await db.exec('rollback to savepoint sp_select_hash');

    await db.exec('savepoint sp_insert_direct');
    await assert.rejects(
      () => db.query(
        `insert into public.personal_access_tokens (user_id, name, token_hash, token_prefix, scopes)
         values ($1, 'Direct', $2, 'pmw_pat_eeeeeeee', array['tasks:write'])`,
        [userA, 'e'.repeat(64)],
      ),
      /permission denied/i,
    );
    await db.exec('rollback to savepoint sp_insert_direct');
  } finally {
    await db.exec('rollback');
  }
});

test('anon has zero access to personal_access_tokens', async () => {
  await db.exec('begin');
  try {
    await db.exec('set local role anon');
    await assert.rejects(
      () => db.query(`select id from public.personal_access_tokens`),
      /permission denied/i,
    );
  } finally {
    await db.exec('rollback');
  }
});

test('account_deletion_scope_v1 allowlists personal_access_tokens without schema_review', async () => {
  const res = await db.query(
    `select public.account_deletion_scope_v1($1::uuid, 'a@example.test') as scope`,
    [userA],
  );
  assert.equal(res.rows[0].scope.supportReason, null);
});
