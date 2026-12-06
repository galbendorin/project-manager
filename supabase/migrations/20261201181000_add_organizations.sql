begin;
set local lock_timeout = '5s';

create table if not exists public.organizations (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  slug text unique,
  billing_owner_id uuid references auth.users(id),
  stripe_customer_id text,
  stripe_subscription_id text,
  plan text not null default 'starter',
  seat_limit integer not null default 5,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

create table if not exists public.organization_members (
  organization_id uuid not null references public.organizations(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  member_email text not null,
  role text not null check (role in ('owner', 'admin', 'member', 'viewer')),
  invited_by_user_id uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (organization_id, user_id)
);

create table if not exists public.organization_invites (
  id uuid primary key default gen_random_uuid(),
  organization_id uuid not null references public.organizations(id) on delete cascade,
  member_email text not null,
  role text not null check (role in ('owner', 'admin', 'member', 'viewer')),
  invited_by_user_id uuid references auth.users(id) on delete set null,
  accepted_by_user_id uuid references auth.users(id) on delete set null,
  accepted_at timestamptz,
  revoked_at timestamptz,
  expires_at timestamptz,
  created_at timestamptz not null default now()
);

create index if not exists organization_members_user_org_idx on public.organization_members (user_id, organization_id);
create index if not exists organization_invites_org_idx on public.organization_invites (organization_id);

alter table public.projects
  add column if not exists organization_id uuid references public.organizations(id) on delete restrict;
create index if not exists projects_organization_id_idx on public.projects (organization_id)
  where organization_id is not null;

-- Stop on a partial out-of-band installation rather than accepting a weaker FK.
do $$
begin
  if not exists (
    select 1 from pg_catalog.pg_constraint c
    join pg_catalog.pg_attribute a on a.attrelid = c.conrelid and c.conkey = array[a.attnum]
    join pg_catalog.pg_attribute parent on parent.attrelid = c.confrelid and c.confkey = array[parent.attnum]
    where c.conrelid = 'public.projects'::regclass and c.confrelid = 'public.organizations'::regclass
      and a.attname = 'organization_id' and not a.attnotnull and parent.attname = 'id'
      and c.contype = 'f' and c.confdeltype = 'r' and c.convalidated
  ) then
    raise exception 'ORGANIZATION_PROJECT_FK_REQUIRED';
  end if;
end
$$;

alter table public.organizations enable row level security;
alter table public.organization_members enable row level security;
alter table public.organization_invites enable row level security;

revoke all on table public.organizations, public.organization_members, public.organization_invites
  from public, anon, authenticated, service_role;
grant select (id, name, slug, plan, seat_limit, created_at, updated_at) on public.organizations to authenticated;
grant select on public.organization_members, public.organization_invites to authenticated;
grant select, insert, update, delete on public.organizations, public.organization_members, public.organization_invites to service_role;

create or replace function public.is_org_member(target_org_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.organization_members m
    where m.organization_id = target_org_id and m.user_id = auth.uid()
  );
$$;
create or replace function public.is_org_admin_or_owner(target_org_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.organization_members m
    where m.organization_id = target_org_id and m.user_id = auth.uid()
      and m.role in ('owner', 'admin')
  );
$$;
create or replace function public.can_edit_org_project(target_org_id uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.organization_members m
    where m.organization_id = target_org_id and m.user_id = auth.uid()
      and m.role in ('owner', 'admin', 'member')
  );
$$;
revoke all on function public.is_org_member(uuid), public.is_org_admin_or_owner(uuid), public.can_edit_org_project(uuid)
  from public, anon, authenticated;
grant execute on function public.is_org_member(uuid), public.is_org_admin_or_owner(uuid), public.can_edit_org_project(uuid)
  to authenticated, service_role;

-- Creation, invitations, billing, and membership mutations are mediated by
-- the service role. The following phase implements those server operations.
drop policy if exists organizations_member_read on public.organizations;
create policy organizations_member_read on public.organizations for select to authenticated
  using (public.is_org_member(id));
drop policy if exists organization_members_roster_read on public.organization_members;
create policy organization_members_roster_read on public.organization_members for select to authenticated
  using (public.is_org_member(organization_id));
drop policy if exists organization_invites_manager_read on public.organization_invites;
create policy organization_invites_manager_read on public.organization_invites for select to authenticated
  using (public.is_org_admin_or_owner(organization_id));

create or replace function public.guard_organization_last_owner()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if new.organization_id is distinct from old.organization_id or new.user_id is distinct from old.user_id then
      raise exception using errcode = '23514', message = 'ORGANIZATION_MEMBERSHIP_IDENTITY_IMMUTABLE';
    end if;
    if old.role <> 'owner' or new.role = 'owner' then return new; end if;
  elsif old.role <> 'owner' then
    return old;
  end if;

  -- Updating the parent serializes removals, including concurrent transactions
  -- using repeatable read. An already-deleted parent means an FK cascade.
  update public.organizations set updated_at = clock_timestamp() where id = old.organization_id;
  if found and not exists (
    select 1 from public.organization_members m where m.organization_id = old.organization_id
      and m.role = 'owner' and m.user_id <> old.user_id
  ) then
    raise exception using errcode = '23514', message = 'ORGANIZATION_LAST_OWNER_REQUIRED';
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;
revoke all on function public.guard_organization_last_owner() from public, anon, authenticated, service_role;
drop trigger if exists trg_organization_last_owner on public.organization_members;
create trigger trg_organization_last_owner before delete or update of role, organization_id, user_id
on public.organization_members for each row execute function public.guard_organization_last_owner();

-- Keep existing personal and household policies and their RPC checks on the
-- personal project path. CREATE OR REPLACE retains the deployed helper ACLs.
create or replace function public.project_owner_id(target_project_id uuid)
returns uuid language sql stable security definer set search_path = public as $$
  select p.user_id from public.projects p where p.id = target_project_id and p.organization_id is null;
$$;
revoke all on function public.project_owner_id(uuid) from public, anon, authenticated;
grant execute on function public.project_owner_id(uuid) to service_role;

create or replace function public.is_project_member(target_project_id uuid, subject_user uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.project_members pm join public.projects p on p.id = pm.project_id
    where pm.project_id = target_project_id and pm.user_id = subject_user and p.organization_id is null
  );
$$;

-- Older Shopping clients reach this lock before checking the legacy receipt.
-- The personal/household lock order and grants are preserved.
create or replace function public.lock_shopping_project_access(target_project_id uuid, subject_user uuid)
returns void language plpgsql security definer set search_path = '' as $$
declare project_owner uuid;
begin
  if subject_user is null or subject_user is distinct from auth.uid()
  then raise exception 'AUTHENTICATION_REQUIRED'; end if;
  perform 1 from auth.users where id = subject_user for key share;
  if not found then raise exception 'AUTHENTICATION_REQUIRED'; end if;
  select user_id into project_owner from public.projects
    where id = target_project_id and organization_id is null for share;
  if not found then raise exception 'PROJECT_ACCESS_REQUIRED'; end if;
  if project_owner = subject_user then return; end if;
  perform 1 from public.project_members
    where project_id = target_project_id and user_id = subject_user for share;
  if not found then raise exception 'PROJECT_ACCESS_REQUIRED'; end if;
end;
$$;
revoke all on function public.lock_shopping_project_access(uuid, uuid) from public, anon, authenticated;

-- Organisation projects do not consume an individual's personal project
-- allowance. Existing per-project task limits continue to apply.
create or replace function public.enforce_project_creation_quota()
returns trigger language plpgsql security definer set search_path = public as $$
declare
  owner_profile public.user_profiles%rowtype;
  effective_plan text;
  max_projects integer;
  owned_project_count integer;
  existing_project_id uuid := case when tg_op = 'UPDATE' then old.id else null end;
begin
  if new.user_id is null then
    raise exception using errcode = 'P0001', message = 'PROJECT_OWNER_REQUIRED';
  end if;
  if new.organization_id is not null or (tg_op = 'UPDATE' and new.user_id is not distinct from old.user_id) then
    return new;
  end if;

  owner_profile := public.get_or_create_user_profile(new.user_id);
  effective_plan := public.resolve_profile_access_plan(owner_profile, timezone('utc', now()));
  max_projects := public.plan_max_projects(effective_plan);
  if max_projects < 999 then
    select count(*) into owned_project_count from public.projects p
    where p.user_id = new.user_id and p.organization_id is null
      and (existing_project_id is null or p.id <> existing_project_id);
    if owned_project_count >= max_projects then
      raise exception using errcode = 'P0001', message = format('PROJECT_QUOTA_EXCEEDED:%s', max_projects);
    end if;
  end if;
  return new;
end;
$$;
revoke all on function public.enforce_project_creation_quota() from public, anon, authenticated;

create or replace function public.guard_organization_project_scope()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'UPDATE' then
    if new.organization_id is distinct from old.organization_id then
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
drop trigger if exists trg_organization_project_scope on public.projects;
create trigger trg_organization_project_scope before insert or update of organization_id, user_id, id, name, is_demo
on public.projects for each row execute function public.guard_organization_project_scope();

-- A permissive role policy alone would leave the legacy author INSERT policy
-- as an alternative route around organisation checks.
drop policy if exists projects_org_select on public.projects;
create policy projects_org_select on public.projects for select to authenticated
  using (organization_id is not null and public.is_org_member(organization_id));
drop policy if exists projects_org_select_fence on public.projects;
create policy projects_org_select_fence on public.projects as restrictive for select to authenticated
  using (organization_id is null or public.is_org_member(organization_id));
drop policy if exists projects_org_create on public.projects;
create policy projects_org_create on public.projects for insert to authenticated
  with check (organization_id is not null and user_id = auth.uid() and public.can_edit_org_project(organization_id));
drop policy if exists projects_org_insert on public.projects;
create policy projects_org_insert on public.projects as restrictive for insert to authenticated
  with check (organization_id is null or (user_id = auth.uid() and public.can_edit_org_project(organization_id)));
drop policy if exists projects_org_update on public.projects;
create policy projects_org_update on public.projects for update to authenticated
  using (organization_id is not null and public.can_edit_org_project(organization_id))
  with check (organization_id is not null and public.can_edit_org_project(organization_id));
drop policy if exists projects_org_update_fence on public.projects;
create policy projects_org_update_fence on public.projects as restrictive for update to authenticated
  using (organization_id is null or public.can_edit_org_project(organization_id))
  with check (organization_id is null or public.can_edit_org_project(organization_id));
drop policy if exists projects_org_delete on public.projects;
create policy projects_org_delete on public.projects for delete to authenticated
  using (organization_id is not null and public.can_edit_org_project(organization_id));
drop policy if exists projects_org_delete_fence on public.projects;
create policy projects_org_delete_fence on public.projects as restrictive for delete to authenticated
  using (organization_id is null or public.can_edit_org_project(organization_id));

-- Manual tasks follow their project. In particular, a permitted UPDATE in
-- one organisation cannot move a task to another tenant or to personal work.
create or replace function public.guard_organization_todo_scope()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  old_organization_id uuid;
  new_organization_id uuid;
begin
  if new.project_id is not distinct from old.project_id then
    if new.user_id is not distinct from old.user_id then return new; end if;
  end if;
  select p.organization_id into old_organization_id from public.projects p where p.id = old.project_id;
  if new.project_id is not distinct from old.project_id then
    new_organization_id := old_organization_id;
  else
    select p.organization_id into new_organization_id from public.projects p where p.id = new.project_id;
  end if;
  if new_organization_id is distinct from old_organization_id then
    raise exception using errcode = '23514', message = 'TODO_ORGANIZATION_IMMUTABLE';
  end if;
  if old_organization_id is not null and new.user_id is distinct from old.user_id then
    raise exception using errcode = '23514', message = 'ORGANIZATION_TODO_AUTHOR_IMMUTABLE';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_organization_todo_scope() from public, anon, authenticated, service_role;
drop trigger if exists trg_organization_todo_scope on public.manual_todos;
create trigger trg_organization_todo_scope before update of project_id, user_id
on public.manual_todos for each row execute function public.guard_organization_todo_scope();

drop policy if exists manual_todos_org_select on public.manual_todos;
create policy manual_todos_org_select on public.manual_todos for select to authenticated
  using (exists (
    select 1 from public.projects p where p.id = manual_todos.project_id and p.organization_id is not null
      and public.is_org_member(p.organization_id)
  ));
drop policy if exists manual_todos_org_insert on public.manual_todos;
create policy manual_todos_org_insert on public.manual_todos for insert to authenticated
  with check (user_id = auth.uid() and exists (
    select 1 from public.projects p where p.id = manual_todos.project_id and p.organization_id is not null
      and public.can_edit_org_project(p.organization_id)
  ));
drop policy if exists manual_todos_org_update on public.manual_todos;
create policy manual_todos_org_update on public.manual_todos for update to authenticated
  using (exists (
    select 1 from public.projects p where p.id = manual_todos.project_id and p.organization_id is not null
      and public.can_edit_org_project(p.organization_id)
  ))
  with check (exists (
    select 1 from public.projects p where p.id = manual_todos.project_id and p.organization_id is not null
      and public.can_edit_org_project(p.organization_id)
  ));
drop policy if exists manual_todos_org_delete on public.manual_todos;
create policy manual_todos_org_delete on public.manual_todos for delete to authenticated
  using (exists (
    select 1 from public.projects p where p.id = manual_todos.project_id and p.organization_id is not null
      and public.can_edit_org_project(p.organization_id)
  ));

-- Keep project scope authoritative even if an older author policy is present.
drop policy if exists manual_todos_org_read_fence on public.manual_todos;
create policy manual_todos_org_read_fence on public.manual_todos as restrictive for select to authenticated
  using (project_id is null or public.can_access_project(project_id, auth.uid()) or exists (
    select 1 from public.projects p where p.id = manual_todos.project_id and public.is_org_member(p.organization_id)
  ));
drop policy if exists manual_todos_org_write_fence on public.manual_todos;
create policy manual_todos_org_write_fence on public.manual_todos as restrictive for update to authenticated
  using (project_id is null or public.can_access_project(project_id, auth.uid()) or exists (
    select 1 from public.projects p where p.id = manual_todos.project_id and public.can_edit_org_project(p.organization_id)
  ))
  with check (project_id is null or public.can_access_project(project_id, auth.uid()) or exists (
    select 1 from public.projects p where p.id = manual_todos.project_id and public.can_edit_org_project(p.organization_id)
  ));
drop policy if exists manual_todos_org_insert_fence on public.manual_todos;
create policy manual_todos_org_insert_fence on public.manual_todos as restrictive for insert to authenticated
  with check (project_id is null or public.can_access_project(project_id, auth.uid()) or (user_id = auth.uid() and exists (
    select 1 from public.projects p where p.id = manual_todos.project_id and public.can_edit_org_project(p.organization_id)
  )));
drop policy if exists manual_todos_org_delete_fence on public.manual_todos;
create policy manual_todos_org_delete_fence on public.manual_todos as restrictive for delete to authenticated
  using (project_id is null or public.can_access_project(project_id, auth.uid()) or exists (
    select 1 from public.projects p where p.id = manual_todos.project_id and public.can_edit_org_project(p.organization_id)
  ));

commit;
