begin;
set local lock_timeout = '5s';

-- Keep completed attempts after a workspace closes so a delayed create
-- retry cannot resurrect it. Auth deletion clears the actor's receipts.
create table if not exists public.organization_save_receipts (
  actor_id uuid not null,
  request_id uuid not null,
  request_hash bytea not null check (octet_length(request_hash) = 32),
  result jsonb not null,
  primary key (actor_id, request_id)
);
alter table public.organization_save_receipts enable row level security;
revoke all on table public.organization_save_receipts from public, anon, authenticated, service_role;

create or replace function public.manage_organization_save_v1(
  target_user uuid, operation text, input jsonb, request_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  fingerprint bytea;
  receipt public.organization_save_receipts%rowtype;
  outcome jsonb;
begin
  if target_user is null or request_id is null or jsonb_typeof(input) is distinct from 'object'
    or operation is null or operation not in ('create', 'update', 'invite', 'invite-revoke',
      'member-role', 'member-remove', 'assign-project') then
    return jsonb_build_object('code', 'invalid_request');
  end if;

  fingerprint := sha256(convert_to(jsonb_build_array(operation, input)::text, 'UTF8'));
  perform pg_advisory_xact_lock(hashtextextended('pmworkspace:organization-save:'
    || target_user::text || ':' || request_id::text, 0));

  select r.* into receipt from public.organization_save_receipts r
    where r.actor_id = target_user and r.request_id = manage_organization_save_v1.request_id;
  if found then
    if receipt.request_hash <> fingerprint then return jsonb_build_object('code', 'conflict'); end if;
    if operation = 'create' and not exists (
      select 1 from public.organization_members m
      where m.organization_id = (receipt.result->>'organizationId')::uuid and m.user_id = target_user
    ) then return jsonb_build_object('code', 'not_found'); end if;
    return receipt.result;
  end if;

  -- The underlying operation locks the Auth row and enforces existing role,
  -- seat, and deletion rules. The mutation and receipt commit together.
  outcome := public.manage_organization_v1(target_user, operation, input);
  if outcome->>'code' = 'ok' then
    outcome := outcome - 'name' - 'userId';
    insert into public.organization_save_receipts(actor_id, request_id, request_hash, result)
      values (target_user, request_id, fingerprint, outcome);
  end if;
  return outcome;
end;
$$;
revoke all on function public.manage_organization_save_v1(uuid, text, jsonb, uuid)
  from public, anon, authenticated, service_role;
grant execute on function public.manage_organization_save_v1(uuid, text, jsonb, uuid) to service_role;

create or replace function public.clear_organization_save_receipts_on_user_delete()
returns trigger language plpgsql security definer set search_path = '' as $$
begin
  delete from public.organization_save_receipts where actor_id = old.id;
  return old;
end;
$$;
revoke all on function public.clear_organization_save_receipts_on_user_delete()
  from public, anon, authenticated, service_role;
drop trigger if exists trg_clear_organization_save_receipts on auth.users;
create trigger trg_clear_organization_save_receipts after delete on auth.users
  for each row execute function public.clear_organization_save_receipts_on_user_delete();

commit;
