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
const projectA = '33333333-3333-4333-8333-333333333333';
const projectB = '44444444-4444-4444-8444-444444444444';
const todoA = '55555555-5555-4555-8555-555555555555';
const todoA2 = '66666666-6666-4666-8666-666666666666';
const todoB = '77777777-7777-4777-8777-777777777777';
const pillarA = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const pillarAOther = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const goalA = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const inboxA = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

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
    insert into auth.users(id, email) values
      ('${userA}', 'a@example.test'),
      ('${userB}', 'b@example.test');

    create schema if not exists storage;
    create table storage.objects (id uuid primary key default gen_random_uuid(), owner uuid, owner_id text);

    create table public.user_profiles (id uuid primary key, is_admin boolean default false, is_platform_admin boolean default false);
    create table public.organizations (id uuid primary key, billing_owner_id uuid);
    create table public.organization_members (organization_id uuid, user_id uuid, role text);
    create table public.projects (
      id uuid primary key,
      user_id uuid not null references auth.users(id) on delete cascade,
      name text,
      organization_id uuid,
      tasks jsonb default '[]'::jsonb,
      registers jsonb default '{}'::jsonb,
      tracker jsonb default '[]'::jsonb,
      baseline jsonb default '{}'::jsonb,
      status_report jsonb default '{}'::jsonb
    );
    create table public.project_members (id uuid primary key, project_id uuid, user_id uuid, role text, invited_by_user_id uuid);
    create table public.project_member_invites (id uuid primary key, project_id uuid, member_email text, role text, invited_by_user_id uuid, revoked_at timestamptz, accepted_at timestamptz);
    create table public.finance_household_members (id uuid primary key, owner_user_id uuid, member_user_id uuid, member_email text, role text, accepted_at timestamptz, revoked_at timestamptz);
    create table public.manual_todos (
      id uuid primary key,
      project_id uuid references public.projects(id) on delete cascade,
      user_id uuid not null references auth.users(id) on delete cascade,
      title text not null default ''
    );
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

    insert into public.projects (id, user_id, name) values
      ('${projectA}', '${userA}', 'Project A'),
      ('${projectB}', '${userB}', 'Project B');
    insert into public.manual_todos (id, project_id, user_id, title) values
      ('${todoA}', '${projectA}', '${userA}', 'Task A1'),
      ('${todoA2}', null, '${userA}', 'Task A2'),
      ('${todoB}', '${projectB}', '${userB}', 'Task B1');

    grant usage on schema public to anon, authenticated, service_role;
    grant select, insert, update, delete on table public.projects, public.manual_todos to authenticated;
    grant all on table public.projects, public.manual_todos to service_role;
  `);

  const patSql = await readFile(
    new URL('../../supabase/migrations/20261220223000_add_personal_access_tokens.sql', import.meta.url),
    'utf8',
  );
  await db.exec(patSql);

  const lifeSql = await readFile(
    new URL('../../supabase/migrations/20261222000000_add_life_plan.sql', import.meta.url),
    'utf8',
  );
  await db.exec(lifeSql);
});

after(async () => {
  await db.close();
});

test('authenticated user can CRUD own life_profiles, life_pillars, life_goals, life_task_links, and life_inbox_items', async () => {
  await db.exec('begin');
  try {
    await db.query("select set_config('request.jwt.claim.sub', $1, true)", [userA]);
    await db.exec('set local role authenticated');

    await db.query(
      `insert into public.life_profiles (user_id, mission, vision)
       values ($1, 'Live thoughtfully', 'Balanced 2026')`,
      [userA],
    );

    await db.query(
      `insert into public.life_pillars (id, user_id, name, color, cadence, linked_project_id, sort_order)
       values ($1, $2, 'Health', '#10b981', 'monthly', $3, 0),
              ($4, $2, 'Family', '#eab308', 'monthly', null, 1)`,
      [pillarA, userA, projectA, pillarAOther],
    );

    await db.query(
      `insert into public.life_goals (id, user_id, pillar_id, year, title)
       values ($1, $2, $3, 2026, 'Run 5k regularly')`,
      [goalA, userA, pillarA],
    );

    // Reject cross-pillar goal link in life_task_links
    await db.exec('savepoint sp_cross_pillar_goal');
    await assert.rejects(
      () => db.query(
        `insert into public.life_task_links (todo_id, user_id, pillar_id, goal_id, plan_year, plan_month, motivation)
         values ($1, $2, $3, $4, 2026, 12, 'want')`,
        [todoA, userA, pillarAOther, goalA],
      ),
    );
    await db.exec('rollback to savepoint sp_cross_pillar_goal');

    // Valid link succeeds
    await db.query(
      `insert into public.life_task_links (todo_id, user_id, pillar_id, goal_id, plan_year, plan_month, motivation)
       values ($1, $2, $3, $4, 2026, 12, 'want')`,
      [todoA, userA, pillarA, goalA],
    );

    await db.query(
      `insert into public.life_inbox_items (id, user_id, title, motivation, mission_fit, pillar_id)
       values ($1, $2, 'Book checkup', 'must', 'aligned', $3)`,
      [inboxA, userA, pillarA],
    );

    // Reject invalid hex color
    await db.exec('savepoint sp_bad_color');
    await assert.rejects(
      () => db.query(
        `insert into public.life_pillars (user_id, name, color) values ($1, 'Bad', 'green')`,
        [userA],
      ),
    );
    await db.exec('rollback to savepoint sp_bad_color');

    // Commit valid rows for subsequent isolation & cascade tests
    await db.exec('commit');
  } catch (err) {
    await db.exec('rollback');
    throw err;
  }
});

test('RLS isolates userB from userA rows and blocks cross-owner linking', async () => {
  await db.exec('begin');
  try {
    await db.query("select set_config('request.jwt.claim.sub', $1, true)", [userB]);
    await db.exec('set local role authenticated');

    for (const table of ['life_profiles', 'life_pillars', 'life_goals', 'life_task_links', 'life_inbox_items']) {
      const res = await db.query(`select * from public.${table}`);
      assert.equal(res.rows.length, 0, `${table} should return 0 rows to userB`);
    }

    // Cannot link userA's project
    await db.exec('savepoint sp_foreign_project');
    await assert.rejects(
      () => db.query(
        `insert into public.life_pillars (user_id, name, linked_project_id) values ($1, 'Spy', $2)`,
        [userB, projectA],
      ),
    );
    await db.exec('rollback to savepoint sp_foreign_project');

    // Cannot add goal to userA's pillar
    await db.exec('savepoint sp_foreign_pillar_goal');
    await assert.rejects(
      () => db.query(
        `insert into public.life_goals (user_id, pillar_id, year, title) values ($1, $2, 2026, 'Hijack')`,
        [userB, pillarA],
      ),
    );
    await db.exec('rollback to savepoint sp_foreign_pillar_goal');

    // Cannot link userA's todo
    const ownPillarRes = await db.query(
      `insert into public.life_pillars (user_id, name) values ($1, 'Own B') returning id`,
      [userB],
    );
    const pillarB = ownPillarRes.rows[0].id;

    await db.exec('savepoint sp_foreign_todo_link');
    await assert.rejects(
      () => db.query(
        `insert into public.life_task_links (todo_id, user_id, pillar_id, plan_year, plan_month)
         values ($1, $2, $3, 2026, 12)`,
        [todoA2, userB, pillarB],
      ),
    );
    await db.exec('rollback to savepoint sp_foreign_todo_link');

    // Cannot promote/link userA's todo in life_inbox_items
    await db.exec('savepoint sp_foreign_inbox_todo');
    await assert.rejects(
      () => db.query(
        `insert into public.life_inbox_items (user_id, title, promoted_todo_id)
         values ($1, 'Foreign todo ref', $2)`,
        [userB, todoA],
      ),
    );
    await db.exec('rollback to savepoint sp_foreign_inbox_todo');
  } finally {
    await db.exec('rollback');
  }
});

test('anon has zero access to all five life_* tables', async () => {
  await db.exec('begin');
  try {
    await db.exec('set local role anon');
    for (const table of ['life_profiles', 'life_pillars', 'life_goals', 'life_task_links', 'life_inbox_items']) {
      await db.exec(`savepoint sp_anon_${table}`);
      await assert.rejects(
        () => db.query(`select * from public.${table}`),
        /permission denied/i,
      );
      await db.exec(`rollback to savepoint sp_anon_${table}`);
    }
  } finally {
    await db.exec('rollback');
  }
});

test('deleting manual_todos cascades life_task_links and account_deletion_scope_v1 allowlists all life_* tables', async () => {
  const scopeRes = await db.query(
    `select public.account_deletion_scope_v1($1::uuid, 'a@example.test') as scope`,
    [userA],
  );
  assert.equal(scopeRes.rows[0].scope.supportReason, null);

  await db.exec('begin');
  try {
    await db.exec('set local role service_role');
    await db.query(`delete from public.manual_todos where id = $1`, [todoA]);
    const remaining = await db.query(`select * from public.life_task_links where todo_id = $1`, [todoA]);
    assert.equal(remaining.rows.length, 0);
  } finally {
    await db.exec('rollback');
  }
});
