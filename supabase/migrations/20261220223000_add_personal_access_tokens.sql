-- Personal Access Tokens for scoped external Quick Capture (iPhone Siri/Shortcuts)
-- and Remote MCP Server (AI assistants). Stores only SHA-256 hashes, never raw tokens.
-- Apply BEFORE deploying server/client code that reads or writes personal_access_tokens.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create table if not exists public.personal_access_tokens (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (pg_catalog.char_length(pg_catalog.btrim(name)) between 1 and 80),
  token_hash text not null unique check (token_hash ~ '^[0-9a-f]{64}$'),
  token_prefix text not null check (pg_catalog.char_length(token_prefix) between 8 and 24),
  scopes text[] not null check (
    cardinality(scopes) > 0
    and scopes <@ array['projects:read', 'tasks:read', 'tasks:write']
  ),
  expires_at timestamptz null,
  last_used_at timestamptz null,
  revoked_at timestamptz null,
  created_at timestamptz not null default timezone('utc', now())
);

create index if not exists idx_personal_access_tokens_user_created
  on public.personal_access_tokens (user_id, created_at desc);

create index if not exists idx_personal_access_tokens_active_hash
  on public.personal_access_tokens (token_hash)
  where revoked_at is null;

alter table public.personal_access_tokens enable row level security;

revoke all on table public.personal_access_tokens from public, anon, authenticated;
grant select (id, user_id, name, token_prefix, scopes, expires_at, last_used_at, revoked_at, created_at)
  on table public.personal_access_tokens to authenticated;
grant all on table public.personal_access_tokens to service_role;

drop policy if exists personal_access_tokens_select_own on public.personal_access_tokens;
create policy personal_access_tokens_select_own
  on public.personal_access_tokens
  for select
  to authenticated
  using (auth.uid() = user_id);

-- Update guarded account deletion scope allowlist so personal_access_tokens
-- (which cleanly cascades on auth.users delete) does not trigger schema_review.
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
      'organization_invites','organization_members','organizations','personal_access_tokens',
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

notify pgrst, 'reload schema';

commit;
