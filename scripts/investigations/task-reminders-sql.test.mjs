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
const projectA = '44444444-4444-4444-8444-444444444444';

async function asUser(userId, action, role = 'authenticated') {
  await db.exec('begin');
  try {
    await db.query("select set_config('request.jwt.claim.sub', $1, true)", [userId || '']);
    await db.exec(`set local role ${role}`);
    return await action();
  } finally {
    await db.exec('rollback');
  }
}

before(async () => {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;

    create schema if not exists auth;
    create table auth.users (id uuid primary key);
    create or replace function auth.uid() returns uuid
    language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    grant usage on schema auth to anon, authenticated;
    grant execute on function auth.uid() to anon, authenticated;

    insert into auth.users(id) values ('${userA}'), ('${userB}');

    create table public.projects (
      id uuid primary key,
      user_id uuid not null references auth.users(id) on delete cascade
    );
    insert into public.projects(id, user_id) values ('${projectA}', '${userA}');

    create table public.project_members (
      id uuid primary key default gen_random_uuid(),
      project_id uuid not null references public.projects(id) on delete cascade,
      user_id uuid not null references auth.users(id) on delete cascade,
      member_email text not null,
      role text not null default 'editor',
      invited_by_user_id uuid not null references auth.users(id)
    );

    create table public.manual_todos (
      id uuid primary key default gen_random_uuid(),
      user_id uuid not null references auth.users(id) on delete cascade,
      project_id uuid null references public.projects(id) on delete cascade,
      title text not null default '',
      due_date date null,
      owner_text text not null default '',
      assignee_user_id uuid null references auth.users(id) on delete set null,
      status text not null default 'Open' check (status in ('Open', 'Done')),
      recurrence jsonb null,
      completed_at timestamptz null,
      created_at timestamptz not null default timezone('utc', now()),
      updated_at timestamptz not null default timezone('utc', now()),
      description text not null default '',
      kanban_column_id uuid null,
      kanban_position double precision not null default 0,
      source_type text not null default '',
      source_batch_id uuid null,
      meta jsonb not null default '{}'::jsonb
    );

    create or replace function public.can_access_manual_todo(target_project_id uuid, row_user_id uuid, subject_user uuid)
    returns boolean language sql security definer stable set search_path = public as $$
      select case
        when subject_user is null then false
        when target_project_id is null then row_user_id = subject_user
        else exists (select 1 from public.projects p where p.id = target_project_id and p.user_id = subject_user)
          or exists (select 1 from public.project_members pm where pm.project_id = target_project_id and pm.user_id = subject_user)
      end;
    $$;

    alter table public.manual_todos enable row level security;
    create policy manual_todos_select on public.manual_todos for select to authenticated
      using (public.can_access_manual_todo(project_id, user_id, auth.uid()));
    create policy manual_todos_insert on public.manual_todos for insert to authenticated
      with check (auth.uid() = user_id and public.can_access_manual_todo(project_id, user_id, auth.uid()));
    create policy manual_todos_update on public.manual_todos for update to authenticated
      using (public.can_access_manual_todo(project_id, user_id, auth.uid()))
      with check (public.can_access_manual_todo(project_id, user_id, auth.uid()));
    create policy manual_todos_delete on public.manual_todos for delete to authenticated
      using (public.can_access_manual_todo(project_id, user_id, auth.uid()));

    grant usage on schema public to anon, authenticated, service_role;
    grant select, insert, update, delete on public.manual_todos to authenticated, service_role;
    grant select on public.projects, public.project_members to authenticated, service_role;
  `);

  const recurringSql = await readFile(
    new URL('../sql/2026-11-23_atomic_recurring_todo_completion.sql', import.meta.url),
    'utf8',
  );
  await db.exec(recurringSql);

  const remindersSql = await readFile(
    new URL('../../supabase/migrations/20261220213000_add_task_reminders.sql', import.meta.url),
    'utf8',
  );
  await db.exec(remindersSql);

  const remindersV2Sql = await readFile(
    new URL('../../supabase/migrations/20261222100000_recurring_task_reminders_v2.sql', import.meta.url),
    'utf8',
  );
  await db.exec(remindersV2Sql);
});

after(async () => {
  await db.close();
});

test('reminder trigger normalizes timezone, clears fields on null, and resets sent_at on reschedule', async () => {
  await asUser(userA, async () => {
    const inserted = await db.query(
      `insert into public.manual_todos (user_id, title, remind_at, reminder_timezone)
       values ($1, 'Call client', '2026-12-21T09:00:00Z', '  Europe/London  ')
       returning id, remind_at, reminder_timezone, reminder_sent_at`,
      [userA],
    );
    const todoId = inserted.rows[0].id;
    assert.equal(inserted.rows[0].reminder_timezone, 'Europe/London');
    assert.equal(inserted.rows[0].reminder_sent_at, null);

    // Marking reminder_sent_at alone preserves it.
    const sent = await db.query(
      `update public.manual_todos
       set reminder_sent_at = '2026-12-21T09:01:00Z'
       where id = $1
       returning remind_at, reminder_sent_at`,
      [todoId],
    );
    assert.equal(new Date(sent.rows[0].reminder_sent_at).toISOString(), '2026-12-21T09:01:00.000Z');

    // Rescheduling remind_at without changing reminder_sent_at re-arms it.
    const rescheduled = await db.query(
      `update public.manual_todos
       set remind_at = '2026-12-22T10:30:00Z'
       where id = $1
       returning remind_at, reminder_timezone, reminder_sent_at`,
      [todoId],
    );
    assert.equal(new Date(rescheduled.rows[0].remind_at).toISOString(), '2026-12-22T10:30:00.000Z');
    assert.equal(rescheduled.rows[0].reminder_timezone, 'Europe/London');
    assert.equal(rescheduled.rows[0].reminder_sent_at, null);

    // Clearing remind_at clears both reminder_sent_at and reminder_timezone.
    await db.query(
      `update public.manual_todos set reminder_sent_at = '2026-12-22T10:31:00Z' where id = $1`,
      [todoId],
    );
    const cleared = await db.query(
      `update public.manual_todos
       set remind_at = null
       where id = $1
       returning remind_at, reminder_timezone, reminder_sent_at`,
      [todoId],
    );
    assert.equal(cleared.rows[0].remind_at, null);
    assert.equal(cleared.rows[0].reminder_timezone, null);
    assert.equal(cleared.rows[0].reminder_sent_at, null);
  });
});

const formatUtcDate = (date) => date.toISOString().slice(0, 10);

const getFutureUkDstTransitionFixture = () => {
  const year = new Date().getUTCFullYear() + 1;
  const march31 = new Date(Date.UTC(year, 2, 31));
  const lastSundayDay = 31 - march31.getUTCDay();
  const fridayBefore = new Date(Date.UTC(year, 2, lastSundayDay - 2));
  const mondayAfter = new Date(Date.UTC(year, 2, lastSundayDay + 1));
  const nextFridayAfter = new Date(Date.UTC(year, 2, lastSundayDay + 5));
  return {
    friday: formatUtcDate(fridayBefore),
    monday: formatUtcDate(mondayAfter),
    nextFriday: formatUtcDate(nextFridayAfter),
  };
};

const getFutureJanuaryGmtTuesdayFixture = () => {
  const year = new Date().getUTCFullYear() + 1;
  const jan1 = new Date(Date.UTC(year, 0, 1));
  const offsetToTuesday = (2 - jan1.getUTCDay() + 7) % 7;
  const tuesday = new Date(Date.UTC(year, 0, 1 + offsetToTuesday));
  const wednesday = new Date(Date.UTC(year, 0, 2 + offsetToTuesday));
  return {
    tuesday: formatUtcDate(tuesday),
    wednesday: formatUtcDate(wednesday),
  };
};

test('recurring completion carries local wall-clock reminder across UK GMT->BST DST boundary', async () => {
  const { friday, monday } = getFutureUkDstTransitionFixture();
  await asUser(userA, async () => {
    // Friday before last Sunday of March 09:00 GMT == 09:00Z; next weekday is Monday 09:00 BST == 08:00Z.
    const inserted = await db.query(
      `insert into public.manual_todos (user_id, title, due_date, recurrence, remind_at, reminder_timezone, reminder_sent_at)
       values ($1, 'Morning standup', $2::date, '{"type":"weekdays","interval":1}'::jsonb, ($2 || 'T09:00:00Z')::timestamptz, 'Europe/London', ($2 || 'T09:01:00Z')::timestamptz)
       returning id`,
      [userA, friday],
    );
    const res = await db.query(
      `select public.complete_recurring_manual_todo_v1($1::uuid, $2::date, ($2 || 'T10:00:00Z')::timestamptz, null::uuid, false, null::timestamptz) as payload`,
      [inserted.rows[0].id, friday],
    );
    const followUp = res.rows[0].payload.follow_up_todo;
    assert.equal(followUp.due_date, monday);
    assert.equal(followUp.reminder_timezone, 'Europe/London');
    assert.equal(followUp.reminder_sent_at, null);
    assert.equal(new Date(followUp.remind_at).toISOString(), `${monday}T08:00:00.000Z`);
  });
});

test('recurring completion advances overdue reminder strictly past completion time', async () => {
  const { tuesday, wednesday } = getFutureJanuaryGmtTuesdayFixture();
  await asUser(userA, async () => {
    // Completed Tuesday 10:00Z after 09:00 wall-clock -> jumps past 16+ years to Wednesday 09:00Z
    const afterTime = await db.query(
      `insert into public.manual_todos (user_id, title, due_date, recurrence, remind_at, reminder_timezone)
       values ($1, 'ANAF overdue after', '2010-01-01', '{"type":"weekdays","interval":1}'::jsonb, '2010-01-01T09:00:00Z', 'Europe/London')
       returning id`,
      [userA],
    );
    const resAfter = await db.query(
      `select public.complete_recurring_manual_todo_v1($1::uuid, $2::date, ($2 || 'T10:00:00Z')::timestamptz, null::uuid, false, null::timestamptz) as payload`,
      [afterTime.rows[0].id, tuesday],
    );
    const followUpAfter = resAfter.rows[0].payload.follow_up_todo;
    assert.equal(followUpAfter.reminder_sent_at, null);
    assert.equal(new Date(followUpAfter.remind_at).toISOString(), `${wednesday}T09:00:00.000Z`);

    // Completed Tuesday 08:00Z before 09:00 wall-clock -> schedules same-day Tuesday 09:00Z
    const beforeTime = await db.query(
      `insert into public.manual_todos (user_id, title, due_date, recurrence, remind_at, reminder_timezone)
       values ($1, 'ANAF overdue before', '2010-01-01', '{"type":"weekdays","interval":1}'::jsonb, '2010-01-01T09:00:00Z', 'Europe/London')
       returning id`,
      [userA],
    );
    const resBefore = await db.query(
      `select public.complete_recurring_manual_todo_v1($1::uuid, $2::date, ($2 || 'T08:00:00Z')::timestamptz, null::uuid, false, null::timestamptz) as payload`,
      [beforeTime.rows[0].id, tuesday],
    );
    const followUpBefore = resBefore.rows[0].payload.follow_up_todo;
    assert.equal(new Date(followUpBefore.remind_at).toISOString(), `${tuesday}T09:00:00.000Z`);
  });

  const privs = (await db.query(`
    select
      has_function_privilege('anon', 'public.complete_recurring_manual_todo_v1(uuid, date, timestamptz, uuid, boolean, timestamptz)', 'execute') as anon_exec,
      has_function_privilege('public', 'public.complete_recurring_manual_todo_v1(uuid, date, timestamptz, uuid, boolean, timestamptz)', 'execute') as public_exec,
      has_function_privilege('authenticated', 'public.complete_recurring_manual_todo_v1(uuid, date, timestamptz, uuid, boolean, timestamptz)', 'execute') as auth_exec
  `)).rows[0];
  assert.equal(privs.anon_exec, false);
  assert.equal(privs.public_exec, false);
  assert.equal(privs.auth_exec, true);
});

test('recurring completion safely falls back to Europe/London for invalid timezone', async () => {
  const { friday, nextFriday } = getFutureUkDstTransitionFixture();
  await asUser(userA, async () => {
    const inserted = await db.query(
      `insert into public.manual_todos (user_id, title, due_date, recurrence, remind_at, reminder_timezone)
       values ($1, 'Invalid tz task', $2::date, '{"type":"weekly","interval":1}'::jsonb, ($2 || 'T09:00:00Z')::timestamptz, 'Not/A_Zone')
       returning id`,
      [userA, friday],
    );
    const res = await db.query(
      `select public.complete_recurring_manual_todo_v1($1::uuid, $2::date, ($2 || 'T10:00:00Z')::timestamptz, null::uuid, false, null::timestamptz) as payload`,
      [inserted.rows[0].id, friday],
    );
    const followUp = res.rows[0].payload.follow_up_todo;
    assert.equal(followUp.due_date, nextFriday);
    assert.equal(followUp.reminder_timezone, 'Europe/London');
    assert.equal(followUp.reminder_sent_at, null);
    assert.equal(new Date(followUp.remind_at).toISOString(), `${nextFriday}T08:00:00.000Z`);
  });
});

test('RLS isolates private task reminders between users', async () => {
  await db.exec('begin');
  try {
    await db.query("select set_config('request.jwt.claim.sub', $1, true)", [userA]);
    await db.exec('set local role authenticated');
    const inserted = await db.query(
      `insert into public.manual_todos (user_id, title, remind_at, reminder_timezone)
       values ($1, 'Private reminder', '2026-12-21T14:00:00Z', 'Europe/London')
       returning id`,
      [userA],
    );
    const todoId = inserted.rows[0].id;

    await db.query("select set_config('request.jwt.claim.sub', $1, true)", [userB]);
    const readRes = await db.query(
      `select id, remind_at from public.manual_todos where id = $1`,
      [todoId],
    );
    assert.equal(readRes.rows.length, 0);

    const updateRes = await db.query(
      `update public.manual_todos set remind_at = '2026-12-25T10:00:00Z' where id = $1 returning id`,
      [todoId],
    );
    assert.equal(updateRes.rows.length, 0);
  } finally {
    await db.exec('rollback');
  }
});
