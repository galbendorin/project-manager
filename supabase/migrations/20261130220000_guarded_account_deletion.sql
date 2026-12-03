begin;

-- No client access. Keep a short-lived receipt after Auth deletion without
-- retaining the account ID, email, project names, or Stripe identifiers.
create table if not exists public.account_deletion_requests (
  reference uuid primary key,
  user_id uuid unique,
  scope_token text,
  billing_token text,
  billing_verified boolean not null default false,
  attempt_id uuid,
  leased_until timestamptz,
  completed_at timestamptz,
  check ((completed_at is null) = (user_id is not null))
);
alter table public.account_deletion_requests enable row level security;
revoke all on table public.account_deletion_requests from public, anon, authenticated, service_role;
grant select on table public.account_deletion_requests to service_role;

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
    if has_guest_rows then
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
    from public.projects p where p.user_id = target_user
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

create or replace function public.account_deletion_billing_v1(target_user uuid)
returns jsonb language sql security definer set search_path = '' as $$
  select jsonb_build_object(
    'customer', p.stripe_customer_id,
    'subscriptions', to_jsonb(array_remove(array[p.subscription_id,p.stripe_subscription_id], null)),
    'status', case when coalesce(nullif(p.stripe_customer_id,''),nullif(p.subscription_id,''),nullif(p.stripe_subscription_id,'')) is not null
      then p.subscription_status else null end,
    'checkouts', (select coalesce(jsonb_agg(jsonb_build_object(
      'session', c.stripe_session_id, 'customer', c.stripe_customer_id
    ) order by c.id), '[]'::jsonb) from public.billing_checkout_sessions c where c.user_id = target_user),
    'uncertain', (
      (p.plan = 'pro' and coalesce(nullif(p.stripe_customer_id,''),nullif(p.subscription_id,''),nullif(p.stripe_subscription_id,'')) is null)
      or exists (select 1 from public.billing_checkout_sessions c where c.user_id = target_user
        and nullif(btrim(c.stripe_session_id),'') is null)
      or (select count(*) from public.billing_checkout_sessions c where c.user_id = target_user) > 25
      or exists (select 1 from public.user_profiles other where other.id <> target_user and (
        other.stripe_customer_id = p.stripe_customer_id
        or other.subscription_id in (p.subscription_id,p.stripe_subscription_id)
        or other.stripe_subscription_id in (p.subscription_id,p.stripe_subscription_id)
        or other.stripe_customer_id in (select c.stripe_customer_id from public.billing_checkout_sessions c where c.user_id = target_user)
      ))
      or exists (select 1 from public.billing_checkout_sessions other where other.user_id <> target_user and (
        other.stripe_customer_id = p.stripe_customer_id
        or other.stripe_customer_id in (select c.stripe_customer_id from public.billing_checkout_sessions c where c.user_id = target_user)
      ))
    )
  ) from (select target_user as id) a left join public.user_profiles p using (id);
$$;
revoke all on function public.account_deletion_billing_v1(uuid) from public, anon, authenticated, service_role;

create or replace function public.manage_account_deletion_v1(
  target_user uuid, operation text, confirmed_email text default null,
  expected_scope text default null, acknowledge_shared boolean default false,
  request_reference uuid default null, attempt uuid default null
)
returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  account_email text;
  verified_at timestamptz;
  scope jsonb;
  billing jsonb;
  billing_token text;
  progress public.account_deletion_requests%rowtype;
  new_attempt uuid;
begin
  if operation = 'release' then
    update public.account_deletion_requests set attempt_id = null, leased_until = null
    where user_id = target_user and attempt_id = attempt;
    return jsonb_build_object('code','released');
  end if;

  if operation = 'begin' then
    -- Serializes new checkout creation, other attempts and account deletion.
    select u.email,u.email_confirmed_at into account_email,verified_at from auth.users u where u.id = target_user for update;
  else
    select u.email,u.email_confirmed_at into account_email,verified_at from auth.users u where u.id = target_user;
  end if;
  if not found or verified_at is null or nullif(btrim(account_email),'') is null then
    return jsonb_build_object('code','account_unavailable');
  end if;
  select * into progress from public.account_deletion_requests where user_id = target_user;

  if operation = 'mark_billing' then
    update public.account_deletion_requests set billing_verified = true
    where user_id = target_user and attempt_id = attempt and leased_until > clock_timestamp();
    return jsonb_build_object('code',case when found then 'billing_verified' else 'busy' end);
  end if;

  scope := public.account_deletion_scope_v1(target_user,account_email);
  billing := public.account_deletion_billing_v1(target_user);
  billing_token := encode(sha256(convert_to((billing - 'status')::text, 'UTF8')), 'hex');
  scope := scope || jsonb_build_object('subscriptionStatus',billing->>'status',
    'stage',case when progress.billing_verified then 'billing_verified' when progress.reference is not null then 'started' else 'none' end,
    'reference',progress.reference);
  if billing->>'uncertain' = 'true' and scope->>'supportReason' is null then
    scope := scope || jsonb_build_object('supportReason','billing_review');
  end if;
  if scope->>'supportReason' is not null then return scope || jsonb_build_object('code','support'); end if;
  if operation = 'inspect' then return scope || jsonb_build_object('code','eligible'); end if;
  if operation is distinct from 'begin' or request_reference is null then return jsonb_build_object('code','invalid_request'); end if;
  if lower(btrim(coalesce(confirmed_email,''))) <> lower(btrim(account_email)) then
    return jsonb_build_object('code','email_mismatch');
  end if;
  if progress.leased_until > clock_timestamp() then return scope || jsonb_build_object('code','busy'); end if;
  if expected_scope is distinct from scope->>'scopeToken'
    or (jsonb_array_length(scope->'sharedSpaces') > 0 and acknowledge_shared is distinct from true) then
    return scope || jsonb_build_object('code','scope_changed');
  end if;

  delete from public.account_deletion_requests where completed_at < clock_timestamp() - interval '30 days';
  new_attempt := gen_random_uuid();
  insert into public.account_deletion_requests as r (reference,user_id,scope_token,billing_token,attempt_id,leased_until)
  values (request_reference,target_user,expected_scope,billing_token,new_attempt,clock_timestamp() + interval '10 minutes')
  on conflict (user_id) do update set scope_token = excluded.scope_token,
    billing_token = excluded.billing_token, billing_verified = r.billing_verified and r.billing_token = excluded.billing_token,
    attempt_id = excluded.attempt_id, leased_until = excluded.leased_until
  returning * into progress;
  return scope || jsonb_build_object('code','started','reference',progress.reference,'attemptId',new_attempt,
    'stage',case when progress.billing_verified then 'billing_verified' else 'started' end,
    'billing',case when progress.billing_verified then null else billing end);
end;
$$;
revoke all on function public.manage_account_deletion_v1(uuid,text,text,text,boolean,uuid,uuid) from public, anon, authenticated;
grant execute on function public.manage_account_deletion_v1(uuid,text,text,text,boolean,uuid,uuid) to service_role;

create or replace function public.guard_checkout_during_account_deletion_v1()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  perform 1 from auth.users where id = new.user_id for key share;
  if exists (select 1 from public.account_deletion_requests where user_id = new.user_id) then
    raise exception 'ACCOUNT_DELETION_IN_PROGRESS';
  end if;
  return new;
end;
$$;
revoke all on function public.guard_checkout_during_account_deletion_v1() from public, anon, authenticated, service_role;
drop trigger if exists trg_account_deletion_guard_checkout on public.billing_checkout_sessions;
create trigger trg_account_deletion_guard_checkout before insert on public.billing_checkout_sessions
for each row execute function public.guard_checkout_during_account_deletion_v1();

-- Run the app cleanup inside the Auth hard-delete transaction. Any conflict
-- or Auth error rolls back both the cleanup and its completion receipt.
create or replace function public.finalize_guarded_account_deletion_v1()
returns trigger language plpgsql security definer set search_path = '' as $$
declare
  progress public.account_deletion_requests%rowtype;
  scope jsonb;
  billing jsonb;
  email text := lower(btrim(coalesce(old.email,'')));
  relation text;
begin
  select * into progress from public.account_deletion_requests where user_id = old.id for update;
  if not found then return old; end if;
  if not progress.billing_verified or progress.leased_until is null or progress.leased_until <= clock_timestamp() then
    raise exception 'ACCOUNT_DELETION_NOT_READY';
  end if;

  -- The Auth DELETE holds the user row; these locks additionally serialize
  -- membership rows without recipient FKs and edits that change only scope.
  set local lock_timeout = '3s';
  lock table public.project_member_invites, public.finance_household_members in share row exclusive mode;
  perform 1 from public.profiles where id = old.id for update;
  perform 1 from public.projects where user_id = old.id order by id for update;
  perform 1 from public.project_members where project_id in (select id from public.projects where user_id = old.id)
    or user_id = old.id or invited_by_user_id = old.id order by id for update;
  perform 1 from public.user_profiles where id = old.id for update;
  perform 1 from public.finance_categories where user_id = old.id for update;
  perform 1 from public.finance_budget_items where user_id = old.id for update;
  perform 1 from public.finance_scenarios where user_id = old.id for update;
  perform 1 from public.finance_month_reconciliations where user_id = old.id for update;
  foreach relation in array array[
    'manual_todos','task_board_columns','task_board_cards','task_card_checklists','task_card_checklist_items','time_entries',
    'shopping_contributions','meal_library_meals','meal_plan_weeks','meal_plan_grocery_batches',
    'baby_profiles','baby_feed_entries','baby_nappy_entries','baby_sleep_blocks','baby_weight_entries',
    'habit_items','habit_entries','habit_reminders','billing_checkout_sessions'
  ] loop
    execute format('select 1 from public.%I where user_id = $1 for update', relation) using old.id;
  end loop;

  scope := public.account_deletion_scope_v1(old.id,old.email);
  billing := public.account_deletion_billing_v1(old.id);
  if scope->>'scopeToken' is distinct from progress.scope_token or scope->>'supportReason' is not null
    or billing->>'uncertain' = 'true'
    or encode(sha256(convert_to((billing - 'status')::text,'UTF8')),'hex') is distinct from progress.billing_token then
    raise exception 'ACCOUNT_DELETION_SCOPE_CHANGED';
  end if;

  -- Guest membership and recipient-only invitation identity may be removed.
  -- Supported nullable actor references are scrubbed by their existing FKs.
  delete from public.project_member_invites i
  where i.accepted_by_user_id = old.id or (i.accepted_by_user_id is null and email <> '' and i.member_email = email)
    or i.invited_by_user_id = old.id;
  delete from public.project_members m where m.user_id = old.id;
  delete from public.finance_household_members f
  where f.member_user_id = old.id or (f.member_user_id is null and email <> '' and f.member_email = email);
  delete from public.api_rate_limits r where old.id::text = any(string_to_array(r.rate_key, ':'));

  -- Remove personal plans before recipes. Q08's composite FKs are preserved.
  delete from public.meal_plan_entries e using public.meal_plan_weeks w
  where e.week_id = w.id and (w.user_id = old.id or w.shopping_project_id in
    (select id from public.projects where user_id = old.id));
  delete from public.meal_plan_weeks w where w.user_id = old.id or w.shopping_project_id in
    (select id from public.projects where user_id = old.id);
  delete from public.projects where user_id = old.id;

  update public.account_deletion_requests set user_id = null, scope_token = null, billing_token = null,
    attempt_id = null, leased_until = null, completed_at = clock_timestamp()
  where reference = progress.reference;
  return old;
end;
$$;
revoke all on function public.finalize_guarded_account_deletion_v1() from public, anon, authenticated, service_role;
drop trigger if exists trg_finalize_guarded_account_deletion on auth.users;
create trigger trg_finalize_guarded_account_deletion before delete on auth.users
for each row execute function public.finalize_guarded_account_deletion_v1();

-- Schedule expiry when the environment already provides pg_cron. The begin
-- operation also removes expired receipts, including on isolated databases.
do $$
begin
  if to_regprocedure('cron.schedule(text,text,text)') is not null then
    perform cron.schedule('pmw-account-deletion-receipt-expiry', '29 3 * * *',
      'delete from public.account_deletion_requests where completed_at < clock_timestamp() - interval ''30 days''');
  end if;
end;
$$;

commit;
