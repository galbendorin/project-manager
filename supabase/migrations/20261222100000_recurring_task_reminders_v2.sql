-- Recurring task reminders v2 (Option B support):
-- Advance follow-up reminder past completion time so completing an overdue
-- recurring task never schedules a dead past reminder.
-- Preserve exact 6-arg signature and lock execution grants to authenticated, service_role.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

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
  effective_now timestamptz := now();
  v_reference_now timestamptz;
  existing public.manual_todos%rowtype;
  updated_row public.manual_todos%rowtype;
  follow_up_row public.manual_todos%rowtype;
  follow_up_exists_hidden boolean := false;
  base_due_date date;
  computed_next_due_date date;
  target_follow_up_id uuid;
  v_tz text;
  v_local_time time;
  v_remind_date date;
  v_ref_local_date date;
  v_rec_type text;
  v_rec_interval integer;
  v_steps integer := 0;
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

  v_reference_now := greatest(coalesce(p_completed_at, effective_now), effective_now);
  base_due_date := coalesce(updated_row.due_date, p_fallback_date, (effective_now at time zone 'utc')::date);
  computed_next_due_date := public.next_recurring_todo_due_date_v1(base_due_date, updated_row.recurrence);

  if computed_next_due_date is not null then
    if updated_row.remind_at is not null then
      v_tz := coalesce(nullif(pg_catalog.btrim(updated_row.reminder_timezone), ''), 'Europe/London');
      begin
        v_local_time := (updated_row.remind_at at time zone v_tz)::time;
        v_remind_date := computed_next_due_date;
        computed_next_remind_at := (v_remind_date + v_local_time) at time zone v_tz;
        computed_reminder_timezone := v_tz;
      exception
        when invalid_parameter_value then
          v_tz := 'Europe/London';
          v_local_time := (updated_row.remind_at at time zone v_tz)::time;
          v_remind_date := computed_next_due_date;
          computed_next_remind_at := (v_remind_date + v_local_time) at time zone v_tz;
          computed_reminder_timezone := v_tz;
      end;

      v_rec_type := case
        when jsonb_typeof(updated_row.recurrence) = 'string' then lower(btrim(updated_row.recurrence #>> '{}'))
        when jsonb_typeof(updated_row.recurrence) = 'object' then lower(btrim(coalesce(updated_row.recurrence->>'type', '')))
        else ''
      end;
      v_rec_interval := case
        when jsonb_typeof(updated_row.recurrence) = 'object'
          and nullif(btrim(coalesce(updated_row.recurrence->>'interval', '')), '') ~ '^[0-9]+$'
          then greatest(1, least((btrim(updated_row.recurrence->>'interval'))::integer, 1000))
        else 1
      end;
      v_ref_local_date := (v_reference_now at time zone v_tz)::date;

      if v_rec_type in ('weekday', 'weekdays') and v_rec_interval = 1 and v_remind_date < (v_ref_local_date - 2) then
        v_remind_date := v_ref_local_date - 1;
        computed_next_remind_at := (v_remind_date + v_local_time) at time zone v_tz;
      end if;

      while computed_next_remind_at <= v_reference_now and v_steps < 4000 loop
        v_remind_date := public.next_recurring_todo_due_date_v1(v_remind_date, updated_row.recurrence);
        exit when v_remind_date is null;
        computed_next_remind_at := (v_remind_date + v_local_time) at time zone v_tz;
        v_steps := v_steps + 1;
      end loop;

      if computed_next_remind_at <= v_reference_now then
        computed_next_remind_at := null;
        computed_reminder_timezone := null;
      end if;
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
