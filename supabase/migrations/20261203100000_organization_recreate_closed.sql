begin;
set local lock_timeout = '5s';

create or replace function public.manage_organization_save_v1(
  target_user uuid, operation text, input jsonb, request_id uuid
) returns jsonb language plpgsql security definer set search_path = '' as $$
declare
  fingerprint bytea;
  receipt public.organization_save_receipts%rowtype;
  outcome jsonb;
  created_org_id uuid;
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
    if operation = 'create' then
      created_org_id := (receipt.result->>'organizationId')::uuid;
      if not exists (select 1 from public.organizations o where o.id = created_org_id) then
        -- Return one stable replacement ID to every tab holding this receipt.
        -- Replaying the old request alone never creates a workspace.
        return jsonb_build_object('code', 'not_found', 'nextCreateRequestId', substr(encode(sha256(convert_to(
          'pmworkspace:organization-recreate:' || target_user::text || ':' || request_id::text, 'UTF8')), 'hex'), 1, 32)::uuid);
      end if;
      if not exists (select 1 from public.organization_members m
        where m.organization_id = created_org_id and m.user_id = target_user
      ) then return jsonb_build_object('code', 'not_found'); end if;
    end if;
    return receipt.result;
  end if;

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

commit;
