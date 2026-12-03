begin;
set local lock_timeout = '5s';

-- Keep personal DELETE policies and organisation editor permissions intact.
alter policy projects_org_delete on public.projects
  using (organization_id is not null and public.is_org_admin_or_owner(organization_id));
alter policy projects_org_delete_fence on public.projects
  using (organization_id is null or public.is_org_admin_or_owner(organization_id));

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
  invite_id uuid := (input->>'inviteId')::uuid;
  closing boolean := operation = 'update' and coalesce(input->'delete' = 'true'::jsonb, false);
  deletion public.account_deletion_requests%rowtype;
begin
  -- Lock users first so hard deletion cannot overlap a new ownership edge.
  perform 1 from auth.users u where u.id in (target_user, member_id) order by u.id for share;
  select lower(btrim(u.email)), u.email_confirmed_at into actor_email, email_verified_at
    from auth.users u where u.id = target_user;
  if not found or nullif(actor_email, '') is null then return jsonb_build_object('code', 'forbidden'); end if;
  select d.* into deletion from public.account_deletion_requests d where d.user_id = target_user;
  if found and (
    deletion.leased_until > clock_timestamp()
    or not (closing or (operation = 'member-role' and requested_role is not distinct from 'owner'))
  ) then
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
      if not exists (
        select 1 from public.organization_members issuer
        where issuer.organization_id = org.id and issuer.user_id = invite.invited_by_user_id
          and (issuer.role = 'owner' or (issuer.role = 'admin' and invite.role <> 'owner'))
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
  -- Serialize issuance with guarded deletion of the recipient before taking the workspace lock.
  if operation = 'invite' and requested_email is not null and char_length(requested_email) <= 320 then
    perform pg_advisory_xact_lock(hashtextextended('pmworkspace:organization-invite:' || requested_email, 0));
  end if;
  select o.* into org from public.organizations o where o.id = org_id for update;
  select m.role into actor_role from public.organization_members m
    where m.organization_id = org_id and m.user_id = target_user;
  if actor_role is null or actor_role not in ('owner', 'admin') then return jsonb_build_object('code', 'forbidden'); end if;

  if deletion.user_id is not null and (
    actor_role <> 'owner'
    or exists (select 1 from public.organization_members m
      where m.organization_id = org_id and m.role = 'owner' and m.user_id <> target_user)
  ) then return jsonb_build_object('code', 'deletion_in_progress'); end if;

  case operation
  when 'update' then
    if closing then
      if actor_role <> 'owner' then return jsonb_build_object('code', 'forbidden'); end if;
      if exists (select 1 from public.projects p where p.organization_id = org_id) then
        return jsonb_build_object('code', 'organization_has_projects');
      end if;
      if exists (select 1 from public.organization_members m
        where m.organization_id = org_id and m.user_id <> target_user)
      then return jsonb_build_object('code', 'organization_has_members'); end if;
      if org.stripe_customer_id is not null or org.stripe_subscription_id is not null or org.billing_owner_id is not null then
        return jsonb_build_object('code', 'organization_has_billing');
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

  when 'invite-revoke' then
    if invite_id is null then return jsonb_build_object('code', 'invalid_request'); end if;
    select i.* into invite from public.organization_invites i
      where i.id = invite_id and i.organization_id = org_id;
    if not found or invite.accepted_at is not null then return jsonb_build_object('code', 'not_found'); end if;
    if invite.role = 'owner' and actor_role <> 'owner' then return jsonb_build_object('code', 'forbidden'); end if;
    if invite.revoked_at is null then
      update public.organization_invites set revoked_at = clock_timestamp() where id = invite.id;
      update public.organizations set updated_at = clock_timestamp() where id = org.id;
    end if;
    return jsonb_build_object('code', 'ok', 'organizationId', org_id, 'inviteId', invite.id);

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
    if operation = 'member-remove' or (member_role in ('owner', 'admin') and requested_role <> member_role) then
      update public.organization_invites i set revoked_at = clock_timestamp()
        where i.organization_id = org_id and i.invited_by_user_id = member_id
          and i.accepted_at is null and i.revoked_at is null
          and (operation = 'member-remove' or requested_role not in ('owner', 'admin')
            or (requested_role = 'admin' and i.role = 'owner'));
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

create or replace function public.account_deletion_scope_v1(target_user uuid, target_email text)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  snapshot jsonb;
  public_spaces jsonb;
  blocked text;
  relation record;
  has_guest_rows boolean;
  finance_members jsonb;
  organization_memberships jsonb;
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

  select coalesce(jsonb_agg(jsonb_build_array(m.organization_id, m.role,
      (select jsonb_agg(o.user_id order by o.user_id) from public.organization_members o
        where o.organization_id = m.organization_id and o.role = 'owner')) order by m.organization_id), '[]'::jsonb)
    into organization_memberships from public.organization_members m where m.user_id = target_user;

  return jsonb_build_object('supportReason', blocked, 'sharedSpaces', public_spaces, 'scopeToken',
    encode(sha256(convert_to((jsonb_build_array(target_user,email,snapshot,finance_members)
      || case when organization_memberships = '[]'::jsonb then '[]'::jsonb
        else jsonb_build_array(organization_memberships) end)::text, 'UTF8')), 'hex'));
end;
$$;
revoke all on function public.account_deletion_scope_v1(uuid, text) from public, anon, authenticated, service_role;

-- The existing Auth trigger runs before finalize_guarded_account_deletion_v1.
-- Its changes roll back with the Auth transaction if final validation fails.
create or replace function public.lock_account_deletion_organizations_v1()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  email text := lower(btrim(coalesce(old.email, '')));
begin
  if not exists (select 1 from public.account_deletion_requests d where d.user_id = old.id) then
    return old;
  end if;

  set local lock_timeout = '3s';
  if email <> '' then
    perform pg_advisory_xact_lock(hashtextextended('pmworkspace:organization-invite:' || email, 0));
  end if;
  perform 1 from public.organizations o
    where exists (select 1 from public.organization_members m where m.organization_id = o.id and m.user_id = old.id)
      or exists (select 1 from public.organization_invites i where i.organization_id = o.id and (
        i.invited_by_user_id = old.id or i.accepted_by_user_id = old.id
        or (i.accepted_by_user_id is null and email <> '' and lower(btrim(i.member_email)) = email)
      ))
    order by o.id for update of o;

  delete from public.organization_invites i
    where i.accepted_at is null and i.accepted_by_user_id is null
      and email <> '' and lower(btrim(i.member_email)) = email;
  update public.organization_invites i set member_email = ''
    where i.accepted_at is not null and (
      i.accepted_by_user_id = old.id
      or (i.accepted_by_user_id is null and email <> '' and lower(btrim(i.member_email)) = email)
    );
  update public.organization_invites i set revoked_at = clock_timestamp()
    where i.invited_by_user_id = old.id and i.accepted_at is null and i.revoked_at is null;

  delete from public.api_rate_limits
    where split_part(rate_key, ':', 1) = 'organization' and split_part(rate_key, ':', 3) = old.id::text;
  return old;
end;
$$;
revoke all on function public.lock_account_deletion_organizations_v1() from public, anon, authenticated, service_role;

commit;
