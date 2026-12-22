-- Life Plan core schema (private per-user strategy, pillars, goals, task links, and Kaizen inbox).
-- Apply BEFORE merging/deploying client code that reads or writes life_* tables.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '30s';

create table if not exists public.life_profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  mission text not null default '' check (pg_catalog.char_length(mission) <= 1000),
  vision text not null default '' check (pg_catalog.char_length(vision) <= 1000),
  kaizen_lanes jsonb not null default '["Planned","Ball on my side","Waiting on others","Today"]'::jsonb
    check (jsonb_typeof(kaizen_lanes) = 'array'),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create table if not exists public.life_pillars (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  name text not null check (pg_catalog.char_length(pg_catalog.btrim(name)) between 1 and 80),
  why_statement text not null default '' check (pg_catalog.char_length(why_statement) <= 500),
  color text not null default '#6366f1' check (color ~ '^#[0-9a-fA-F]{6}$'),
  cadence text not null default 'monthly' check (cadence in ('monthly', 'quarterly', 'ongoing')),
  linked_project_id uuid null references public.projects(id) on delete set null,
  sort_order integer not null default 0,
  archived_at timestamptz null,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  unique (id, user_id)
);

create index if not exists idx_life_pillars_user_order
  on public.life_pillars (user_id, sort_order, created_at);

create table if not exists public.life_goals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  pillar_id uuid not null,
  year integer not null check (year between 2020 and 2100),
  month integer null check (month is null or month between 1 and 12),
  title text not null check (pg_catalog.char_length(pg_catalog.btrim(title)) between 1 and 200),
  why_note text not null default '' check (pg_catalog.char_length(why_note) <= 500),
  status text not null default 'active' check (status in ('active', 'achieved', 'paused', 'dropped')),
  sort_order integer not null default 0,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  foreign key (pillar_id, user_id) references public.life_pillars(id, user_id) on delete cascade
);

create index if not exists idx_life_goals_user_year_pillar
  on public.life_goals (user_id, year, pillar_id);

create table if not exists public.life_task_links (
  todo_id uuid primary key references public.manual_todos(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  pillar_id uuid not null,
  goal_id uuid null references public.life_goals(id) on delete set null,
  plan_year integer not null check (plan_year between 2020 and 2100),
  plan_month integer not null check (plan_month between 1 and 12),
  motivation text not null default 'want' check (motivation in ('want', 'must')),
  kaizen_lane text not null default 'Planned'
    check (pg_catalog.char_length(pg_catalog.btrim(kaizen_lane)) between 1 and 60),
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now()),
  foreign key (pillar_id, user_id) references public.life_pillars(id, user_id) on delete cascade
);

create index if not exists idx_life_task_links_user_period
  on public.life_task_links (user_id, plan_year, plan_month);

create index if not exists idx_life_task_links_user_pillar
  on public.life_task_links (user_id, pillar_id);

create table if not exists public.life_inbox_items (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  title text not null check (pg_catalog.char_length(pg_catalog.btrim(title)) between 1 and 280),
  notes text not null default '' check (pg_catalog.char_length(notes) <= 2000),
  motivation text null check (motivation is null or motivation in ('want', 'must', 'delegate')),
  mission_fit text null check (mission_fit is null or mission_fit in ('aligned', 'not_mine')),
  pillar_id uuid null references public.life_pillars(id) on delete set null,
  drop_reason text not null default '' check (pg_catalog.char_length(drop_reason) <= 500),
  status text not null default 'inbox' check (status in ('inbox', 'dropped', 'promoted')),
  promoted_todo_id uuid null references public.manual_todos(id) on delete set null,
  created_at timestamptz not null default timezone('utc', now()),
  updated_at timestamptz not null default timezone('utc', now())
);

create index if not exists idx_life_inbox_items_user_status_created
  on public.life_inbox_items (user_id, status, created_at desc);

alter table public.life_profiles enable row level security;
alter table public.life_pillars enable row level security;
alter table public.life_goals enable row level security;
alter table public.life_task_links enable row level security;
alter table public.life_inbox_items enable row level security;

revoke all on table
  public.life_profiles,
  public.life_pillars,
  public.life_goals,
  public.life_task_links,
  public.life_inbox_items
  from public, anon, authenticated;

grant select, insert, update, delete on table
  public.life_profiles,
  public.life_pillars,
  public.life_goals,
  public.life_task_links,
  public.life_inbox_items
  to authenticated;

grant all on table
  public.life_profiles,
  public.life_pillars,
  public.life_goals,
  public.life_task_links,
  public.life_inbox_items
  to service_role;

drop policy if exists life_profiles_own on public.life_profiles;
create policy life_profiles_own
  on public.life_profiles
  for all
  to authenticated
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

drop policy if exists life_pillars_own on public.life_pillars;
create policy life_pillars_own
  on public.life_pillars
  for all
  to authenticated
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and (
      linked_project_id is null
      or exists (
        select 1 from public.projects p
        where p.id = life_pillars.linked_project_id and p.user_id = auth.uid()
      )
    )
  );

drop policy if exists life_goals_own on public.life_goals;
create policy life_goals_own
  on public.life_goals
  for all
  to authenticated
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and exists (
      select 1 from public.life_pillars lp
      where lp.id = life_goals.pillar_id and lp.user_id = auth.uid()
    )
  );

drop policy if exists life_task_links_own on public.life_task_links;
create policy life_task_links_own
  on public.life_task_links
  for all
  to authenticated
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and exists (
      select 1 from public.life_pillars lp
      where lp.id = life_task_links.pillar_id and lp.user_id = auth.uid()
    )
    and exists (
      select 1 from public.manual_todos mt
      where mt.id = life_task_links.todo_id and mt.user_id = auth.uid()
    )
    and (
      goal_id is null
      or exists (
        select 1 from public.life_goals lg
        where lg.id = life_task_links.goal_id
          and lg.user_id = auth.uid()
          and lg.pillar_id = life_task_links.pillar_id
      )
    )
  );

drop policy if exists life_inbox_items_own on public.life_inbox_items;
create policy life_inbox_items_own
  on public.life_inbox_items
  for all
  to authenticated
  using (auth.uid() = user_id)
  with check (
    auth.uid() = user_id
    and (
      pillar_id is null
      or exists (
        select 1 from public.life_pillars lp
        where lp.id = life_inbox_items.pillar_id and lp.user_id = auth.uid()
      )
    )
    and (
      promoted_todo_id is null
      or exists (
        select 1 from public.manual_todos mt
        where mt.id = life_inbox_items.promoted_todo_id and mt.user_id = auth.uid()
      )
    )
  );

-- Update guarded account deletion scope allowlist so life_* tables
-- (which cleanly cascade on auth.users delete) do not trigger schema_review
-- and cross-owner project references remain guarded.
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
    ('habit_entries','household_project_id'), ('habit_reminders','household_project_id'),
    ('life_pillars','linked_project_id')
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
      'finance_scenario_changes','finance_scenarios','habit_entries','habit_items','habit_reminders',
      'life_goals','life_inbox_items','life_pillars','life_profiles','life_task_links','manual_todos',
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
