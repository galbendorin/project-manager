-- Read-only. Run on the intended Supabase project before installing Step 13b.
-- Reports schema only. No account, object, checkout, or project records are read.
with relations as (
  select c.oid, n.nspname as schema_name, c.relname as table_name
  from pg_catalog.pg_class c
  join pg_catalog.pg_namespace n on n.oid = c.relnamespace
  where c.relkind in ('r', 'p')
    and (n.nspname = 'public' or (n.nspname, c.relname) in (('auth','users'), ('storage','objects')))
)
select 'foreign key' as kind, c.conrelid::regclass::text || '.' || c.conname as object_name,
  pg_catalog.pg_get_constraintdef(c.oid) as definition
from pg_catalog.pg_constraint c
where c.contype = 'f'
  and (c.conrelid in (select oid from relations where schema_name = 'public')
    or c.confrelid in (select oid from relations)
      and c.conrelid::regclass::text not like 'auth.%')
union all
select 'ownership and actors', r.schema_name || '.' || r.table_name,
  string_agg(a.attname || ' ' || pg_catalog.format_type(a.atttypid, a.atttypmod), ', ' order by a.attname)
from relations r
join pg_catalog.pg_attribute a on a.attrelid = r.oid and a.attnum > 0 and not a.attisdropped
where a.attname ~ '(user|owner|member|invited|accepted|assignee|actor|project|author|created_by)'
group by r.schema_name, r.table_name
union all
select 'trigger', r.schema_name || '.' || r.table_name || '.' || t.tgname,
  pg_catalog.pg_get_triggerdef(t.oid)
from relations r
join pg_catalog.pg_trigger t on t.tgrelid = r.oid and not t.tgisinternal
where r.schema_name <> 'public'
  or r.table_name in ('projects','project_members','project_member_invites','finance_household_members',
    'user_profiles','billing_checkout_sessions')
union all
select 'auth trigger privilege', current_user,
  pg_catalog.has_table_privilege(current_user, 'auth.users', 'TRIGGER')::text
union all
select 'storage policy', policyname, concat_ws(' | ', cmd, qual, with_check)
from pg_catalog.pg_policies where schemaname = 'storage' and tablename = 'objects'
union all
select 'storage read privilege', current_user,
  pg_catalog.has_table_privilege(current_user, 'storage.objects', 'SELECT')::text
order by 1, 2;
