begin;
set local lock_timeout = '5s';

create index if not exists organization_invites_pending_email_idx
  on public.organization_invites (lower(btrim(member_email)), organization_id)
  where accepted_at is null and revoked_at is null;

create or replace function public.manage_organization_v1(target_user uuid, operation text, input jsonb)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  actor_email text;
  email_verified_at timestamptz;
  org_id uuid := (input->>'organizationId')::uuid;
  org public.organizations%rowtype;
  actor_role text;
  member_id uuid := (input->>'userId')::uuid;
  member_role text;
  requested_role text := input->>'role';
  requested_name text := btrim(input->>'name');
  requested_email text := lower(btrim(input->>'email'));
  target_project_id uuid := (input->>'projectId')::uuid;
  selected_project public.projects%rowtype;
  invite public.organization_invites%rowtype;
  accepted_count integer := 0;
  full_count integer := 0;
  last_error text;
  related record;
  related_rows boolean;
begin
  -- Lock users first so hard deletion cannot overlap a new ownership edge.
  perform 1 from auth.users u where u.id in (target_user, member_id) order by u.id for share;
  select lower(btrim(u.email)), u.email_confirmed_at into actor_email, email_verified_at
    from auth.users u where u.id = target_user;
  if not found or nullif(actor_email, '') is null then return jsonb_build_object('code', 'forbidden'); end if;
  if exists (select 1 from public.account_deletion_requests d where d.user_id = target_user) then
    return jsonb_build_object('code', 'deletion_in_progress');
  end if;

  if operation = 'create' then
    if requested_name is null or char_length(requested_name) not between 1 and 120 or requested_name ~ '[[:cntrl:]]' then
      return jsonb_build_object('code', 'invalid_request');
    end if;
    insert into public.organizations(name) values (requested_name) returning id into org_id;
    insert into public.organization_members(organization_id, user_id, member_email, role)
      values (org_id, target_user, actor_email, 'owner');
    return jsonb_build_object('code', 'ok', 'organizationId', org_id, 'role', 'owner');
  end if;

  if operation = 'accept-invites' then
    if email_verified_at is null then return jsonb_build_object('code', 'email_not_verified'); end if;
    -- Each active invitation reserves a seat. Converting it to a membership
    -- consumes the same seat, including when the workspace is fully reserved.
    for org in
      select o.* from public.organizations o where exists (
        select 1 from public.organization_invites i where i.organization_id = o.id
          and lower(btrim(i.member_email)) = actor_email and i.accepted_at is null
          and i.revoked_at is null and (i.expires_at is null or i.expires_at > clock_timestamp())
      ) order by o.id for update of o
    loop
      select i.* into invite from public.organization_invites i
        where i.organization_id = org.id and lower(btrim(i.member_email)) = actor_email
          and i.accepted_at is null and i.revoked_at is null
          and (i.expires_at is null or i.expires_at > clock_timestamp())
        order by i.created_at desc, i.id limit 1;
      if not found then continue; end if;
      if invite.role = 'owner' and not exists (
        select 1 from public.organization_members issuer
        where issuer.organization_id = org.id and issuer.user_id = invite.invited_by_user_id and issuer.role = 'owner'
      ) then
        update public.organization_invites set revoked_at = clock_timestamp() where id = invite.id;
        update public.organizations set updated_at = clock_timestamp() where id = org.id;
        continue;
      end if;
      if not exists (select 1 from public.organization_members m where m.organization_id = org.id and m.user_id = target_user) then
        if (select count(*) from public.organization_members m where m.organization_id = org.id) >= org.seat_limit then
          full_count := full_count + 1;
          continue;
        end if;
        insert into public.organization_members(organization_id, user_id, member_email, role, invited_by_user_id)
          values (org.id, target_user, actor_email, invite.role, invite.invited_by_user_id);
        accepted_count := accepted_count + 1;
      end if;
      update public.organization_invites set accepted_at = clock_timestamp(), accepted_by_user_id = target_user
        where id = invite.id;
      update public.organizations set updated_at = clock_timestamp() where id = org.id;
    end loop;
    return jsonb_build_object('code', case when full_count > 0 and accepted_count = 0 then 'seat_limit' else 'ok' end,
      'acceptedCount', accepted_count, 'fullCount', full_count);
  end if;

  -- Check membership before obtaining a tenant lock. Recheck the role under
  -- the lock since another request may have demoted or removed this actor.
  if not exists (
    select 1 from public.organization_members m
      where m.organization_id = org_id and m.user_id = target_user and m.role in ('owner', 'admin')
  ) then return jsonb_build_object('code', 'forbidden'); end if;
  select o.* into org from public.organizations o where o.id = org_id for update;
  select m.role into actor_role from public.organization_members m
    where m.organization_id = org_id and m.user_id = target_user;
  if actor_role is null or actor_role not in ('owner', 'admin') then return jsonb_build_object('code', 'forbidden'); end if;

  case operation
  when 'update' then
    if input->'delete' = 'true'::jsonb then
      if actor_role <> 'owner' then return jsonb_build_object('code', 'forbidden'); end if;
      if exists (select 1 from public.projects p where p.organization_id = org_id) then
        return jsonb_build_object('code', 'organization_has_projects');
      end if;
      if org.stripe_customer_id is not null or org.stripe_subscription_id is not null or org.billing_owner_id is not null then
        return jsonb_build_object('code', 'conflict');
      end if;
      delete from public.organizations where id = org_id;
      return jsonb_build_object('code', 'ok', 'organizationId', org_id, 'deleted', true);
    end if;
    if requested_name is null or char_length(requested_name) not between 1 and 120 or requested_name ~ '[[:cntrl:]]' then
      return jsonb_build_object('code', 'invalid_request');
    end if;
    update public.organizations set name = requested_name, updated_at = clock_timestamp() where id = org_id;
    return jsonb_build_object('code', 'ok', 'organizationId', org_id, 'name', requested_name);

  when 'invite' then
    if requested_email is null or char_length(requested_email) > 320 or requested_email !~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'
      or requested_role is null or requested_role not in ('owner', 'admin', 'member', 'viewer') then
      return jsonb_build_object('code', 'invalid_request');
    end if;
    if requested_role = 'owner' and actor_role <> 'owner' then return jsonb_build_object('code', 'forbidden'); end if;
    if exists (
      select 1 from public.organization_members m join auth.users u on u.id = m.user_id
      where m.organization_id = org_id and lower(btrim(u.email)) = requested_email
    ) then return jsonb_build_object('code', 'already_member'); end if;
    if exists (
      select 1 from public.organization_invites i where i.organization_id = org_id
        and lower(btrim(i.member_email)) = requested_email and i.accepted_at is null
        and i.revoked_at is null and (i.expires_at is null or i.expires_at > clock_timestamp())
    ) then return jsonb_build_object('code', 'already_invited'); end if;
    if (select count(*) from public.organization_members m where m.organization_id = org_id)
      + (select count(*) from public.organization_invites i where i.organization_id = org_id
        and i.accepted_at is null and i.revoked_at is null and (i.expires_at is null or i.expires_at > clock_timestamp()))
      >= org.seat_limit then return jsonb_build_object('code', 'seat_limit'); end if;
    insert into public.organization_invites(organization_id, member_email, role, invited_by_user_id, expires_at)
      values (org_id, requested_email, requested_role, target_user, clock_timestamp() + interval '7 days')
      returning * into invite;
    update public.organizations set updated_at = clock_timestamp() where id = org_id;
    return jsonb_build_object('code', 'ok', 'organizationId', org_id, 'inviteId', invite.id, 'expiresAt', invite.expires_at);

  when 'member-role', 'member-remove' then
    if member_id is null then return jsonb_build_object('code', 'invalid_request'); end if;
    select m.role into member_role from public.organization_members m
      where m.organization_id = org_id and m.user_id = member_id;
    if not found then return jsonb_build_object('code', 'not_found'); end if;
    if (member_role = 'owner' or requested_role = 'owner') and actor_role <> 'owner' then
      return jsonb_build_object('code', 'forbidden');
    end if;
    if operation = 'member-role' then
      if requested_role is null or requested_role not in ('owner', 'admin', 'member', 'viewer') then
        return jsonb_build_object('code', 'invalid_request');
      end if;
      if requested_role = 'owner' and exists (select 1 from public.account_deletion_requests d where d.user_id = member_id) then
        return jsonb_build_object('code', 'deletion_in_progress');
      end if;
      update public.organization_members set role = requested_role where organization_id = org_id and user_id = member_id;
    else
      delete from public.organization_members where organization_id = org_id and user_id = member_id;
    end if;
    if operation = 'member-remove' or (member_role = 'owner' and requested_role <> 'owner') then
      update public.organization_invites i set revoked_at = clock_timestamp()
        where i.organization_id = org_id and i.invited_by_user_id = member_id and i.accepted_at is null
          and i.revoked_at is null and (operation = 'member-remove' or i.role = 'owner');
    end if;
    update public.organizations set updated_at = clock_timestamp() where id = org_id;
    return jsonb_build_object('code', 'ok', 'organizationId', org_id, 'userId', member_id);

  when 'assign-project' then
    select p.* into selected_project from public.projects p where p.id = target_project_id and p.user_id = target_user for update;
    if not found then return jsonb_build_object('code', 'forbidden'); end if;
    if selected_project.organization_id = org_id then
      return jsonb_build_object('code', 'ok', 'organizationId', org_id, 'projectId', target_project_id);
    end if;
    if selected_project.organization_id is not null then return jsonb_build_object('code', 'project_already_assigned'); end if;
    if selected_project.is_demo or public.normalize_shopping_title(selected_project.name) = 'shopping list' then
      return jsonb_build_object('code', 'household_project');
    end if;
    -- Personal promotion/return RPCs authorize through the legacy project
    -- path. Preserve that recovery path while an active source link exists.
    if jsonb_path_exists(selected_project.tasks, '$[*] ? (@.originRef != null)')
      or jsonb_path_exists(selected_project.registers, '$.actions[*] ? (@.projectPlanLink != null)')
      or jsonb_path_exists(selected_project.tracker, '$[*] ? (@.projectPlanLink != null)')
      or exists (select 1 from public.manual_todos t where t.project_id = target_project_id
        and t.meta->'projectPlanLink' <> 'null'::jsonb) then
      return jsonb_build_object('code', 'linked_plan_tasks',
        'error', 'Return linked tasks to their original source before moving this project.');
    end if;
    if exists (select 1 from public.project_members m where m.project_id = target_project_id)
      or exists (select 1 from public.project_member_invites i where i.project_id = target_project_id
        and i.accepted_at is null and i.revoked_at is null)
      or exists (select 1 from public.manual_todos t where t.project_id = selected_project.id and t.user_id <> target_user) then
      return jsonb_build_object('code', 'shared_project');
    end if;
    -- Project dependants outside projects/manual_todos retain their existing
    -- personal or household access rules. Refuse a move that strands those rows.
    for related in
      select distinct c.conrelid::regclass as relation_name, a.attname as column_name
      from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
      where c.contype = 'f' and c.confrelid = 'public.projects'::regclass and cardinality(c.conkey) = 1
        and c.conrelid not in ('public.manual_todos'::regclass, 'public.project_members'::regclass, 'public.project_member_invites'::regclass)
    loop
      execute format('select exists (select 1 from %s where %I = $1)', related.relation_name, related.column_name)
        into related_rows using target_project_id;
      if related_rows then
        return jsonb_build_object('code', case when related.column_name in ('shopping_project_id','household_project_id')
          or related.relation_name::text in ('public.shopping_contributions','public.shopping_list_operation_receipts')
          then 'household_project' else 'shared_project' end);
      end if;
    end loop;
    perform set_config('pmw.organization_project_transfer', target_project_id::text, true);
    update public.projects p set organization_id = org_id, updated_at = clock_timestamp() where p.id = target_project_id;
    perform set_config('pmw.organization_project_transfer', '', true);
    return jsonb_build_object('code', 'ok', 'organizationId', org_id, 'projectId', target_project_id);

  else
    return jsonb_build_object('code', 'invalid_request');
  end case;
exception
  when invalid_text_representation then return jsonb_build_object('code', 'invalid_request');
  when raise_exception then
    get stacked diagnostics last_error = message_text;
    if last_error like 'PROJECT_TASK_LIMIT_EXCEEDED:%' then return jsonb_build_object('code', 'project_task_limit'); end if;
    if last_error like 'PROJECT_QUOTA_EXCEEDED:%' then return jsonb_build_object('code', 'project_limit'); end if;
    raise;
  when foreign_key_violation or serialization_failure or deadlock_detected then
    return jsonb_build_object('code', 'conflict');
end;
$$;
revoke all on function public.manage_organization_v1(uuid, text, jsonb) from public, anon, authenticated, service_role;
grant execute on function public.manage_organization_v1(uuid, text, jsonb) to service_role;

-- Lock the same project before adding a legacy link. A foreign key alone
-- checks existence and can accept a link after waiting for a concurrent move.
create or replace function public.guard_legacy_project_link_scope()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  linked_project uuid := (to_jsonb(new)->>tg_argv[0])::uuid;
  linked_organization uuid;
begin
  if linked_project is null then return new; end if;
  select p.organization_id into linked_organization from public.projects p
    where p.id = linked_project for key share;
  if linked_organization is not null then
    raise exception using errcode = '23514', message = 'ORGANIZATION_PROJECT_LEGACY_LINK';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_legacy_project_link_scope() from public, anon, authenticated, service_role;

do $$
declare
  link record;
  trigger_name text;
begin
  for link in
    select distinct c.conrelid::regclass as relation_name, a.attname as column_name
    from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
    join pg_class child on child.oid = c.conrelid
    where c.contype = 'f' and c.confrelid = 'public.projects'::regclass and cardinality(c.conkey) = 1
      and child.relnamespace = 'public'::regnamespace and c.conrelid <> 'public.manual_todos'::regclass
  loop
    trigger_name := 'trg_organization_legacy_link_' || link.column_name;
    execute format('drop trigger if exists %I on %s', trigger_name, link.relation_name);
    execute format('create trigger %I before insert or update of %I on %s for each row execute function public.guard_legacy_project_link_scope(%L)',
      trigger_name, link.column_name, link.relation_name, link.column_name);
  end loop;
end;
$$;

create or replace function public.guard_organization_project_scope()
returns trigger language plpgsql security invoker set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if new.organization_id is distinct from old.organization_id and not (
      old.organization_id is null and new.organization_id is not null
      and coalesce(current_setting('pmw.organization_project_transfer', true), '') = old.id::text
      and current_user = (
        select pg_get_userbyid(p.proowner) from pg_proc p where p.oid = 'public.manage_organization_v1(uuid,text,jsonb)'::regprocedure
      )
    ) then
      raise exception using errcode = '23514', message = 'PROJECT_ORGANIZATION_IMMUTABLE';
    end if;
    if new.organization_id is not null and (new.user_id is distinct from old.user_id or new.id is distinct from old.id) then
      raise exception using errcode = '23514', message = 'ORGANIZATION_PROJECT_IDENTITY_IMMUTABLE';
    end if;
  end if;
  if new.organization_id is not null and
    (public.normalize_shopping_title(new.name) = 'shopping list' or new.is_demo) then
    raise exception using errcode = '23514', message = 'ORGANIZATION_PROJECT_RESERVED';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_organization_project_scope() from public, anon, authenticated, service_role;

create or replace function public.guard_organization_project_quota()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  org_plan text;
  max_projects integer;
begin
  if new.organization_id is null then return new; end if;
  if tg_op = 'UPDATE' and new.organization_id is not distinct from old.organization_id then return new; end if;
  if auth.uid() is not null and not public.can_edit_org_project(new.organization_id) then
    raise exception using errcode = '42501', message = 'ORGANIZATION_PROJECT_ACCESS_REQUIRED';
  end if;
  update public.organizations set updated_at = clock_timestamp() where id = new.organization_id returning plan into org_plan;
  if not found then return new; end if; -- The FK validates the organisation.
  max_projects := public.plan_max_projects(case when org_plan in ('starter','pro','team') then org_plan else 'starter' end);
  if max_projects < 999 and (
    select count(*) from public.projects p where p.organization_id = new.organization_id
  ) >= max_projects then
    raise exception using errcode = 'P0001', message = format('PROJECT_QUOTA_EXCEEDED:%s', max_projects);
  end if;
  return new;
end;
$$;
revoke all on function public.guard_organization_project_quota() from public, anon, authenticated, service_role;
drop trigger if exists trg_projects_organization_quota on public.projects;
create trigger trg_projects_organization_quota before insert or update of organization_id on public.projects
  for each row execute function public.guard_organization_project_quota();

create or replace function public.enforce_project_task_limit_and_household_name_guard()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  owner_profile public.user_profiles%rowtype;
  effective_plan text;
  task_limit integer;
  task_count integer := 0;
  old_task_count integer := 0;
  normalized_name text := public.normalize_shopping_title(new.name);
  existing_named_project_id uuid;
begin
  if new.user_id is null then
    raise exception using errcode = 'P0001', message = 'PROJECT_OWNER_REQUIRED';
  end if;
  if new.organization_id is null then
    owner_profile := public.get_or_create_user_profile(new.user_id);
    effective_plan := public.resolve_profile_access_plan(owner_profile, timezone('utc', now()));
  else
    if auth.uid() is not null and not public.can_edit_org_project(new.organization_id) then
      raise exception using errcode = '42501', message = 'ORGANIZATION_PROJECT_ACCESS_REQUIRED';
    end if;
    select o.plan into effective_plan from public.organizations o where o.id = new.organization_id;
    if effective_plan is null or effective_plan not in ('starter','pro','team') then effective_plan := 'starter'; end if;
  end if;
  task_limit := public.plan_task_hard_limit(effective_plan);

  if jsonb_typeof(coalesce(new.tasks, '[]'::jsonb)) = 'array' then
    task_count := jsonb_array_length(coalesce(new.tasks, '[]'::jsonb));
  end if;

  if tg_op = 'UPDATE' and new.user_id is not distinct from old.user_id
    and new.organization_id is not distinct from old.organization_id then
    if jsonb_typeof(coalesce(old.tasks, '[]'::jsonb)) = 'array' then
      old_task_count := jsonb_array_length(coalesce(old.tasks, '[]'::jsonb));
    end if;
    if task_count > task_limit and task_count > old_task_count then
      raise exception using errcode = 'P0001', message = format('PROJECT_TASK_LIMIT_EXCEEDED:%s', task_limit);
    end if;
  elsif task_count > task_limit then
    raise exception using errcode = 'P0001', message = format('PROJECT_TASK_LIMIT_EXCEEDED:%s', task_limit);
  end if;

  if new.organization_id is null and normalized_name = 'shopping list' then
    select p.id into existing_named_project_id from public.projects p
    where p.user_id = new.user_id
      and public.normalize_shopping_title(p.name) = 'shopping list'
      and (tg_op = 'INSERT' or p.id <> old.id)
    order by p.created_at asc, p.id asc limit 1;
    if existing_named_project_id is not null then
      raise exception using errcode = 'P0001', message = 'SHOPPING_LIST_PROJECT_ALREADY_EXISTS';
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.enforce_project_task_limit_and_household_name_guard() from public, anon, authenticated;
drop trigger if exists trg_projects_enforce_task_limit on public.projects;
create trigger trg_projects_enforce_task_limit before insert or update of name, tasks, user_id, organization_id on public.projects
  for each row execute function public.enforce_project_task_limit_and_household_name_guard();

create or replace function public.account_deletion_scope_v1(target_user uuid, target_email text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  snapshot jsonb;
  public_spaces jsonb;
  blocked text;
  relation record;
  has_guest_rows boolean;
  finance_members jsonb;
  email text := lower(btrim(coalesce(target_email, '')));
begin
  if exists (
    select 1 from public.organization_members m
    where m.user_id = target_user and m.role = 'owner'
      and not exists (select 1 from public.organization_members other
        where other.organization_id = m.organization_id and other.role = 'owner' and other.user_id <> target_user)
  ) then blocked := 'organization_last_owner'; end if;

  -- A project creator FK cascades into the company workspace. Keep those
  -- projects and billing relationships intact pending an ownership handover.
  if blocked is null and (
    exists (select 1 from public.organizations o where o.billing_owner_id = target_user)
    or exists (select 1 from public.projects p where p.user_id = target_user and p.organization_id is not null)
  ) then blocked := 'organization_owned_data'; end if;

  -- Includes archived, former-member and direct-FK contribution rows.
  for relation in select * from (values
    ('manual_todos','project_id'), ('task_board_columns','project_id'),
    ('task_board_cards','project_id'), ('task_card_checklists','project_id'),
    ('task_card_checklist_items','project_id'), ('time_entries','project_id'),
    ('shopping_contributions','project_id'),
    ('meal_library_meals','shopping_project_id'), ('meal_plan_weeks','shopping_project_id'),
    ('meal_plan_grocery_batches','shopping_project_id'),
    ('baby_profiles','household_project_id'), ('baby_feed_entries','household_project_id'),
    ('baby_nappy_entries','household_project_id'), ('baby_sleep_blocks','household_project_id'),
    ('baby_weight_entries','household_project_id'), ('habit_items','household_project_id'),
    ('habit_entries','household_project_id'), ('habit_reminders','household_project_id')
  ) as links(table_name, project_column)
  loop
    execute format(
      'select exists (select 1 from public.%I r join public.projects p on p.id = r.%I where r.user_id = $1 and p.user_id <> $1)',
      relation.table_name, relation.project_column
    ) into has_guest_rows using target_user;
    if has_guest_rows and blocked is null then
      blocked := 'shared_contributions';
      exit;
    end if;
  end loop;

  if blocked is null and (
    exists (select 1 from public.project_members m join public.projects p on p.id = m.project_id
      where m.invited_by_user_id = target_user and m.user_id <> target_user and p.user_id <> target_user)
    or exists (select 1 from public.project_member_invites i join public.projects p on p.id = i.project_id
      where i.invited_by_user_id = target_user and i.member_email <> email and p.user_id <> target_user)
    -- Project documents can contain legacy identity text outside relational FKs.
    or exists (select 1 from public.projects p where p.user_id <> target_user and (
      strpos(lower(jsonb_build_array(p.tasks,p.registers,p.tracker,p.baseline,p.status_report)::text), target_user::text) > 0
      or (email <> '' and strpos(lower(jsonb_build_array(p.tasks,p.registers,p.tracker,p.baseline,p.status_report)::text), email) > 0)
    ))
  ) then blocked := 'shared_contributions'; end if;

  -- Finance is owner-scoped. A foreign-key link across owners would
  -- mutate a surviving household during a cascade or SET NULL.
  if blocked is null then
    for relation in
      select c.conrelid::regclass as child, c.confrelid::regclass as parent, a.attname as column_name
      from pg_constraint c join pg_attribute a on a.attrelid = c.conrelid and a.attnum = c.conkey[1]
      where c.contype = 'f' and cardinality(c.conkey) = 1
        and c.conrelid::regclass::text like 'public.finance\_%'
        and c.confrelid::regclass::text like 'public.finance\_%'
    loop
      execute format('select exists (select 1 from %s c join %s p on p.id = c.%I where p.user_id = $1 and c.user_id <> $1)',
        relation.child, relation.parent, relation.column_name) into has_guest_rows using target_user;
      if has_guest_rows then blocked := 'shared_contributions'; exit; end if;
    end loop;
  end if;

  if blocked is null and exists (
    select 1 from storage.objects s where s.owner = target_user or s.owner_id = target_user::text
  ) then blocked := 'storage_objects'; end if;
  if blocked is null and exists (
    select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
    and permissive = 'PERMISSIVE' and cmd in ('ALL','INSERT','UPDATE')
  ) then blocked := 'storage_policy_review'; end if;

  if blocked is null and exists (
    select 1 from public.user_profiles p where p.id = target_user and (p.is_admin or p.is_platform_admin)
  ) then blocked := 'administrative_account'; end if;

  -- An unknown application relation reachable from an Auth cascade needs
  -- its own ownership review before self-service can operate on the schema.
  if blocked is null and exists (
    with recursive dependent_tables(relation_id) as (
      select 'auth.users'::regclass::oid
      union
      select f.conrelid from pg_constraint f join dependent_tables d on d.relation_id = f.confrelid
      where f.contype = 'f'
    )
    select 1 from dependent_tables d join pg_class c on c.oid = d.relation_id
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname <> 'auth' and (n.nspname <> 'public' or not (c.relname = any(array[
      'ai_generation_reservations','baby_feed_entries','baby_nappy_entries','baby_profiles','baby_sleep_blocks',
      'baby_sleep_entries','baby_weight_entries','billing_checkout_sessions','finance_actual_entries',
      'finance_balance_snapshots','finance_budget_items','finance_categories','finance_goals','finance_household_members',
      'finance_month_reconciliation_lines','finance_month_reconciliations','finance_mortgages','finance_profiles',
      'finance_scenario_changes','finance_scenarios','habit_entries','habit_items','habit_reminders','manual_todos',
      'meal_library_ingredients','meal_library_meals','meal_plan_entries','meal_plan_grocery_batches','meal_plan_weeks',
      'organization_invites','organization_members','organizations',
      'profiles','project_member_invites','project_members','projects','push_subscriptions','shopping_contribution_intents',
      'shopping_contributions','shopping_list_operation_receipts','task_board_cards','task_board_columns',
      'task_card_checklist_items','task_card_checklists','task_eisenhower_preferences','time_entries','user_profiles',
      'weekly_timesheet_entries','weekly_timesheets','weight_entries','weight_tracker_settings'
    ])))
  ) then blocked := 'schema_review'; end if;

  -- A clean snapshot includes member/invite row identities and roles. The
  -- response exposes names and counts only, even on a consent conflict.
  with owned as (
    select p.id, p.name,
      (select coalesce(jsonb_agg(jsonb_build_array(m.id,m.user_id,m.role) order by m.id), '[]'::jsonb)
        from public.project_members m where m.project_id = p.id and m.user_id <> target_user) as members,
      (select coalesce(jsonb_agg(jsonb_build_array(i.id,i.member_email,i.role) order by i.id), '[]'::jsonb)
        from public.project_member_invites i where i.project_id = p.id and i.revoked_at is null
        and i.accepted_at is null) as invitations
    from public.projects p where p.user_id = target_user and p.organization_id is null
  )
  select coalesce(jsonb_agg(to_jsonb(o) order by o.id), '[]'::jsonb),
    coalesce(jsonb_agg(jsonb_build_object(
      'kind', 'project', 'name', o.name, 'collaborators', jsonb_array_length(o.members),
      'pendingInvitations', jsonb_array_length(o.invitations)
    ) order by lower(o.name), o.id) filter (where o.members <> '[]'::jsonb or o.invitations <> '[]'::jsonb), '[]'::jsonb)
  into snapshot, public_spaces from owned o;

  select coalesce(jsonb_agg(jsonb_build_array(f.id,f.member_user_id,f.member_email,f.role,f.accepted_at)
    order by f.id), '[]'::jsonb) into finance_members
  from public.finance_household_members f where f.owner_user_id = target_user and f.revoked_at is null;
  if finance_members <> '[]'::jsonb then
    public_spaces := public_spaces || jsonb_build_array(jsonb_build_object(
      'kind','finance', 'name','Household Finance',
      'collaborators', (select count(*) from jsonb_array_elements(finance_members) m where m->>4 is not null),
      'pendingInvitations', (select count(*) from jsonb_array_elements(finance_members) m where m->>4 is null)
    ));
  end if;

  return jsonb_build_object('supportReason', blocked, 'sharedSpaces', public_spaces, 'scopeToken',
    encode(sha256(convert_to(jsonb_build_array(target_user,email,snapshot,finance_members)::text, 'UTF8')), 'hex'));
end;
$$;
revoke all on function public.account_deletion_scope_v1(uuid, text) from public, anon, authenticated, service_role;

-- Run before the existing Auth cleanup trigger, while Auth holds the user row.
-- Management RPCs acquire user locks before organisation locks in the same order.
create or replace function public.lock_account_deletion_organizations_v1()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if exists (select 1 from public.account_deletion_requests d where d.user_id = old.id) then
    perform 1 from public.organizations o
      join public.organization_members m on m.organization_id = o.id
      where m.user_id = old.id order by o.id for update of o;
    delete from public.api_rate_limits
      where split_part(rate_key, ':', 1) = 'organization' and split_part(rate_key, ':', 3) = old.id::text;
  end if;
  return old;
end;
$$;
revoke all on function public.lock_account_deletion_organizations_v1() from public, anon, authenticated, service_role;
drop trigger if exists trg_account_deletion_organizations_lock on auth.users;
create trigger trg_account_deletion_organizations_lock before delete on auth.users
  for each row execute function public.lock_account_deletion_organizations_v1();

commit;
