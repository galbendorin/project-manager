-- Timed task reminders on public.manual_todos (Phase 1 iPhone Web Push reminders).
-- Apply BEFORE deploying client/server code that reads or writes remind_at.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

alter table public.manual_todos
  add column if not exists remind_at timestamptz null,
  add column if not exists reminder_timezone text null,
  add column if not exists reminder_sent_at timestamptz null;

create index if not exists idx_manual_todos_due_reminders
  on public.manual_todos (remind_at)
  where status = 'Open' and remind_at is not null and reminder_sent_at is null;

create or replace function public.normalize_manual_todo_reminder_v1()
returns trigger
language plpgsql
security invoker
set search_path = ''
as $$
begin
  new.reminder_timezone := nullif(pg_catalog.btrim(coalesce(new.reminder_timezone, '')), '');

  if new.remind_at is null then
    new.reminder_sent_at := null;
    new.reminder_timezone := null;
    return new;
  end if;

  if tg_op = 'UPDATE'
    and new.remind_at is distinct from old.remind_at
    and new.reminder_sent_at is not distinct from old.reminder_sent_at then
    new.reminder_sent_at := null;
  end if;

  return new;
end;
$$;

revoke all on function public.normalize_manual_todo_reminder_v1() from public, anon, authenticated;
grant execute on function public.normalize_manual_todo_reminder_v1() to authenticated, service_role;

drop trigger if exists trg_manual_todo_reminder_normalize_v1 on public.manual_todos;
create trigger trg_manual_todo_reminder_normalize_v1
  before insert or update on public.manual_todos
  for each row execute function public.normalize_manual_todo_reminder_v1();

create or replace function public.complete_recurring_manual_todo_v1(
  p_todo_id uuid,
  p_fallback_date date default null,
  p_completed_at timestamptz default null,
  p_follow_up_id uuid default null,
  p_require_already_done boolean default false,
  p_expected_completed_at timestamptz default null
) returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  actor_id uuid := auth.uid();
  effective_now timestamptz := timezone('utc', now());
  existing public.manual_todos%rowtype;
  updated_row public.manual_todos%rowtype;
  follow_up_row public.manual_todos%rowtype;
  follow_up_exists_hidden boolean := false;
  base_due_date date;
  computed_next_due_date date;
  target_follow_up_id uuid;
  v_tz text;
  v_local_time time;
  computed_next_remind_at timestamptz := null;
  computed_reminder_timezone text := null;
begin
  if actor_id is null then
    raise exception using errcode = '42501', message = 'AUTHENTICATION_REQUIRED';
  end if;

  if p_todo_id is null then
    raise exception using errcode = '22023', message = 'TODO_ID_REQUIRED';
  end if;

  if p_follow_up_id is not null and p_follow_up_id = p_todo_id then
    raise exception using errcode = '22023', message = 'FOLLOW_UP_ID_INVALID';
  end if;

  select *
  into existing
  from public.manual_todos
  where id = p_todo_id
  for update;

  if not found then
    raise exception using errcode = '42501', message = 'TODO_ACCESS_REQUIRED';
  end if;

  if coalesce(p_require_already_done, false) then
    if existing.status is distinct from 'Done'
      or (p_expected_completed_at is not null and existing.completed_at is distinct from p_expected_completed_at) then
      raise exception using errcode = 'P0001', message = 'RECURRING_COMPLETION_STALE';
    end if;
    updated_row := existing;
  elsif existing.status is distinct from 'Done' then
    update public.manual_todos
    set
      status = 'Done',
      completed_at = coalesce(existing.completed_at, p_completed_at, effective_now),
      updated_at = effective_now
    where id = existing.id
    returning * into updated_row;
  else
    updated_row := existing;
  end if;

  base_due_date := coalesce(updated_row.due_date, p_fallback_date, (effective_now at time zone 'utc')::date);
  computed_next_due_date := public.next_recurring_todo_due_date_v1(base_due_date, updated_row.recurrence);

  if computed_next_due_date is not null then
    if updated_row.remind_at is not null then
      v_tz := coalesce(nullif(pg_catalog.btrim(updated_row.reminder_timezone), ''), 'Europe/London');
      begin
        v_local_time := (updated_row.remind_at at time zone v_tz)::time;
        computed_next_remind_at := (computed_next_due_date + v_local_time) at time zone v_tz;
        computed_reminder_timezone := v_tz;
      exception
        when invalid_parameter_value then
          v_tz := 'Europe/London';
          v_local_time := (updated_row.remind_at at time zone v_tz)::time;
          computed_next_remind_at := (computed_next_due_date + v_local_time) at time zone v_tz;
          computed_reminder_timezone := v_tz;
      end;
    end if;

    select *
    into follow_up_row
    from public.manual_todos
    where recurrence_source_todo_id = updated_row.id
    limit 1;

    if follow_up_row.id is null then
      if public.recurring_todo_has_follow_up_v1(updated_row.id) then
        follow_up_exists_hidden := true;
      else
        target_follow_up_id := coalesce(p_follow_up_id, pg_catalog.gen_random_uuid());
        perform pg_catalog.set_config(
          'pmworkspace.recurring_todo_write',
          jsonb_build_object(
            'action', 'complete_recurring',
            'actor', actor_id::text,
            'parentId', updated_row.id::text,
            'followUpId', target_follow_up_id::text
          )::text,
          true
        );
        begin
          insert into public.manual_todos (
            id,
            user_id,
            project_id,
            title,
            description,
            due_date,
            owner_text,
            assignee_user_id,
            status,
            recurrence,
            kanban_column_id,
            kanban_position,
            meta,
            completed_at,
            recurrence_source_todo_id,
            remind_at,
            reminder_timezone,
            reminder_sent_at
          ) values (
            target_follow_up_id,
            actor_id,
            updated_row.project_id,
            coalesce(nullif(updated_row.title, ''), 'New Task'),
            coalesce(updated_row.description, ''),
            computed_next_due_date,
            coalesce(nullif(updated_row.owner_text, ''), 'PM'),
            coalesce(updated_row.assignee_user_id, actor_id),
            'Open',
            updated_row.recurrence,
            updated_row.kanban_column_id,
            0,
            jsonb_build_object('recurrenceSourceTodoId', updated_row.id::text),
            null,
            updated_row.id,
            computed_next_remind_at,
            computed_reminder_timezone,
            null
          )
          returning * into follow_up_row;
          perform pg_catalog.set_config('pmworkspace.recurring_todo_write', '', true);
        exception
          when unique_violation then
            perform pg_catalog.set_config('pmworkspace.recurring_todo_write', '', true);
            select *
            into follow_up_row
            from public.manual_todos
            where recurrence_source_todo_id = updated_row.id
            limit 1;

            if follow_up_row.id is null then
              if public.recurring_todo_has_follow_up_v1(updated_row.id) then
                follow_up_exists_hidden := true;
              else
                raise;
              end if;
            end if;
          when others then
            perform pg_catalog.set_config('pmworkspace.recurring_todo_write', '', true);
            raise;
        end;
      end if;
    end if;

    if not follow_up_exists_hidden
      and (follow_up_row.id is null or follow_up_row.recurrence_source_todo_id is distinct from updated_row.id) then
      raise exception using errcode = '23514', message = 'FOLLOW_UP_LINK_NOT_VERIFIED';
    end if;
  end if;

  return jsonb_build_object(
    'updated_todo', to_jsonb(updated_row),
    'follow_up_todo', case when follow_up_row.id is not null then to_jsonb(follow_up_row) else null end
  );
end;
$$;

revoke all on function public.complete_recurring_manual_todo_v1(uuid, date, timestamptz, uuid, boolean, timestamptz) from public, anon, authenticated;
grant execute on function public.complete_recurring_manual_todo_v1(uuid, date, timestamptz, uuid, boolean, timestamptz) to authenticated, service_role;

notify pgrst, 'reload schema';

commit;
