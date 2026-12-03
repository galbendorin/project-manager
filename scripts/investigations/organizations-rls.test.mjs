import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { createShoppingTestDatabase } from './shopping-test-database.mjs';

const db = await createShoppingTestDatabase();
const id = Object.fromEntries([
  'owner', 'secondOwner', 'admin', 'member', 'viewer', 'outsider', 'personalOwner',
  'alpha', 'beta', 'legacy', 'unshared', 'alphaProject', 'betaProject', 'alphaTask', 'betaTask', 'legacyTask',
].map(key => [key, randomUUID()]));
const readSql = name => readFile(new URL(`../sql/${name}`, import.meta.url), 'utf8');
const migration = await readFile(new URL('../../supabase/migrations/20261201181000_add_organizations.sql', import.meta.url), 'utf8');
const denied = error => error.code === '42501';
const lastOwner = error => error.code === '23514' && error.message.includes('ORGANIZATION_LAST_OWNER_REQUIRED');
const sqlFunction = (source, name) => source.match(new RegExp(`create or replace function public\\.${name}\\([\\s\\S]*?\\$\\$;`))[0];
const count = result => result.rows.length;

async function asUser(userId, callback, role = 'authenticated') {
  return db.transaction(async session => {
    await session.query("select set_config('request.jwt.claim.sub', $1, true)", [userId ?? '']);
    await session.exec(`set local role ${role}`);
    return callback(session);
  });
}

before(async () => {
  await db.exec(`
    create role anon nologin;
    create role authenticated nologin;
    create role service_role nologin bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
    create schema auth;
    grant usage on schema auth to anon, authenticated, service_role;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create table public.profiles(id uuid primary key references auth.users(id), email text, created_at timestamptz default now());
    create table public.projects(
      id uuid primary key default gen_random_uuid(), user_id uuid not null references auth.users(id),
      name text not null, is_demo boolean not null default false, tasks jsonb,
      created_at timestamptz default now(), updated_at timestamptz default now()
    );
    create table public.user_profiles(id uuid primary key references auth.users(id));
    create function public.get_or_create_user_profile(uuid) returns public.user_profiles language sql as
      $$ select row($1)::public.user_profiles $$;
    create function public.resolve_profile_access_plan(public.user_profiles, timestamptz) returns text language sql as
      $$ select 'starter' $$;
  `);
  for (const name of ['2026-02-23_create_manual_todos.sql', '2026-03-24_add_project_members_and_shared_access.sql',
    '2026-03-30_expand_project_sharing_and_pending_invites.sql']) {
    await db.exec((await readSql(name)).replaceAll('create extension if not exists pgcrypto;', ''));
  }
  const entitlements = await readSql('2026-04-18_harden_server_entitlements_and_checkout.sql');
  for (const name of ['normalize_shopping_title', 'plan_max_projects', 'enforce_project_creation_quota']) {
    await db.exec(sqlFunction(entitlements, name));
  }
  await db.exec(sqlFunction(await readSql('2026-09-07_add_shopping_contribution_contract.sql'), 'lock_shopping_project_access'));
  await db.exec(`
    create trigger trg_projects_enforce_creation_quota before insert or update of user_id on public.projects
      for each row execute function public.enforce_project_creation_quota();
    create policy test_legacy_todo_author on public.manual_todos for all to authenticated
      using (user_id = auth.uid()) with check (user_id = auth.uid());
  `);
  for (const user of ['owner', 'secondOwner', 'admin', 'member', 'viewer', 'outsider', 'personalOwner']) {
    await db.query('insert into auth.users(id) values ($1)', [id[user]]);
  }
  await db.query("insert into public.projects(id, user_id, name) values ($1,$3,'Shopping List'),($2,$3,'Private')",
    [id.legacy, id.unshared, id.personalOwner]);
  await db.query(`insert into public.project_members(project_id,user_id,member_email,invited_by_user_id)
    values ($1,$2,'member@example.test',$3)`, [id.legacy, id.member, id.personalOwner]);
  await db.query("insert into public.manual_todos(id,user_id,project_id,title) values ($1,$2,$3,'Personal task')",
    [id.legacyTask, id.personalOwner, id.legacy]);
  await db.exec(migration);
  await db.exec(migration);
  await asUser(null, async session => {
    await session.query(`insert into public.organizations(id,name,stripe_customer_id)
      values ($1,'Alpha','customer-alpha'),($2,'Beta','customer-beta')`, [id.alpha, id.beta]);
    for (const [org, user, role] of [
      ['alpha', 'owner', 'owner'], ['alpha', 'secondOwner', 'owner'], ['alpha', 'admin', 'admin'],
      ['alpha', 'member', 'member'], ['alpha', 'viewer', 'viewer'], ['beta', 'outsider', 'owner'],
    ]) {
      await session.query(`insert into public.organization_members(organization_id,user_id,member_email,role)
        values ($1,$2,$3,$4)`, [id[org], id[user], `${user}@example.test`, role]);
    }
    await session.query(`insert into public.organization_invites(organization_id,member_email,role)
      values ($1,'alpha-invite@example.test','member'),($2,'beta-invite@example.test','member')`, [id.alpha, id.beta]);
    // Simulate a legacy author or membership row that would grant access
    // without the organisation boundary.
    await session.query(`insert into public.projects(id,user_id,organization_id,name)
      values ($1,$3,$4,'Alpha project'),($2,$5,$6,'Beta project')`,
    [id.alphaProject, id.betaProject, id.viewer, id.alpha, id.member, id.beta]);
    await session.query(`insert into public.project_members(project_id,user_id,member_email,invited_by_user_id)
      values ($1,$2,'member@example.test',$3),($4,$5,'viewer@example.test',$3)`,
    [id.betaProject, id.member, id.owner, id.alphaProject, id.viewer]);
    await session.query(`insert into public.manual_todos(id,user_id,project_id,title)
      values ($1,$3,$4,'Alpha task'),($2,$5,$6,'Beta task')`,
    [id.alphaTask, id.betaTask, id.viewer, id.alphaProject, id.member, id.betaProject]);
  }, 'service_role');
});

after(() => db.close());

test('RLS, grants and the project foreign key are installed', async () => {
  const { rows } = await db.query(`select relrowsecurity from pg_class where oid in
    ('public.organizations'::regclass, 'public.organization_members'::regclass, 'public.organization_invites'::regclass)`);
  assert.equal(rows.length, 3);
  assert.ok(rows.every(row => row.relrowsecurity));
  for (const name of ['is_org_member', 'is_org_admin_or_owner', 'can_edit_org_project']) {
    const result = await db.query(`select has_function_privilege('anon',$1,'execute') as anon,
      has_function_privilege('authenticated',$1,'execute') as authenticated,
      has_function_privilege('service_role',$1,'execute') as service,
      exists(select 1 from pg_proc p, aclexplode(p.proacl) acl where p.oid=$1::regprocedure
        and acl.grantee=0 and acl.privilege_type='EXECUTE') as public`, [`public.${name}(uuid)`]);
    assert.deepEqual(result.rows[0], { anon: false, authenticated: true, service: true, public: false });
  }
  await assert.rejects(asUser(null, session => session.query('select id from organizations'), 'anon'), denied);
  await assert.rejects(db.query('delete from organizations where id=$1', [id.alpha]),
    error => ['23001', '23503'].includes(error.code) && error.constraint === 'projects_organization_id_fkey');
});

test('cross-org isolation survives legacy author and project membership records', async () => {
  await asUser(id.member, async session => {
    assert.deepEqual((await session.query('select id from organizations')).rows, [{ id: id.alpha }]);
    const { rows: roster } = await session.query('select organization_id from organization_members');
    assert.equal(roster.length, 5);
    assert.ok(roster.every(row => row.organization_id === id.alpha));
    assert.equal(count(await session.query('select id from organization_invites')), 0);
    assert.equal(count(await session.query('select id from projects where id=$1', [id.betaProject])), 0);
    assert.equal(count(await session.query('select id from manual_todos where id=$1', [id.betaTask])), 0);
    assert.equal(count(await session.query("update projects set name='No' where id=$1 returning id", [id.betaProject])), 0);
    assert.equal(count(await session.query("update manual_todos set title='No' where id=$1 returning id", [id.betaTask])), 0);
    assert.equal(count(await session.query('delete from projects where id=$1 returning id', [id.betaProject])), 0);
    assert.equal(count(await session.query('delete from manual_todos where id=$1 returning id', [id.betaTask])), 0);
  });
  await assert.rejects(asUser(id.member, session => session.query(
    "insert into projects(user_id,organization_id,name) values ($1,$2,'No')", [id.member, id.beta])), denied);
  await assert.rejects(asUser(id.member, session => session.query(
    'insert into manual_todos(user_id,project_id) values ($1,$2)', [id.member, id.betaProject])), denied);
  await assert.rejects(asUser(id.admin, session => session.query('select stripe_customer_id from organizations')), denied);
  await asUser(id.admin, async session => {
    assert.deepEqual((await session.query('select organization_id from organization_invites')).rows, [{ organization_id: id.alpha }]);
  });
  for (const [sql, args] of [
    ["update organizations set name='No' where id=$1", [id.beta]],
    ["update organization_members set role='owner' where organization_id=$1", [id.beta]],
    ['delete from organization_invites where organization_id=$1', [id.beta]],
    ["update organization_members set role='owner' where organization_id=$1 and user_id=$2", [id.alpha, id.member]],
  ]) {
    await assert.rejects(asUser(id.admin, session => session.query(sql, args)), denied);
  }
});

test('viewer reads but cannot mutate, and member, admin and owner can write', async () => {
  await asUser(id.viewer, async session => {
    assert.equal(count(await session.query('select id from projects where id=$1', [id.alphaProject])), 1);
    assert.equal(count(await session.query('select id from manual_todos where id=$1', [id.alphaTask])), 1);
    for (const [table, rowId, assignment] of [
      ['projects', id.alphaProject, "name='No'"], ['manual_todos', id.alphaTask, "title='No'"],
    ]) {
      assert.equal(count(await session.query(`update ${table} set ${assignment} where id=$1 returning id`, [rowId])), 0);
      assert.equal(count(await session.query(`delete from ${table} where id=$1 returning id`, [rowId])), 0);
    }
  });
  await assert.rejects(asUser(id.viewer, session => session.query(
    "insert into projects(user_id,organization_id,name) values ($1,$2,'No')", [id.viewer, id.alpha])), denied);
  await assert.rejects(asUser(id.viewer, session => session.query(
    'insert into manual_todos(user_id,project_id) values ($1,$2)', [id.viewer, id.alphaProject])), denied);
  for (const role of ['member', 'admin', 'owner']) {
    await asUser(id[role], async session => {
      const { rows: [project] } = await session.query(
        'insert into projects(user_id,organization_id,name) values ($1,$2,$3) returning id', [id[role], id.alpha, role]);
      const { rows: [task] } = await session.query(
        'insert into manual_todos(user_id,project_id) values ($1,$2) returning id', [id[role], project.id]);
      assert.equal(count(await session.query("update projects set name='Changed' where id=$1 returning id", [id.alphaProject])), 1);
      assert.equal(count(await session.query(
        "update manual_todos set title='Changed', project_id=$1 where id=$2 returning id", [project.id, id.alphaTask])), 1);
      await session.query('update manual_todos set project_id=$1 where id=$2', [id.alphaProject, id.alphaTask]);
      assert.equal(count(await session.query('delete from manual_todos where id=$1 returning id', [task.id])), 1);
      assert.equal(count(await session.query('delete from projects where id=$1 returning id', [project.id])), 1);
    });
  }
});

test('personal projects, personal tasks, collaborator permissions and Shopping access stay available', async () => {
  await asUser(id.member, async session => {
    assert.deepEqual((await session.query('select id from projects where organization_id is null')).rows, [{ id: id.legacy }]);
    assert.equal(count(await session.query("update projects set name='Shopping List' where id=$1 returning id", [id.legacy])), 1);
    assert.equal(count(await session.query("update manual_todos set title='Shared edit' where id=$1 returning id", [id.legacyTask])), 1);
    assert.equal(count(await session.query('delete from projects where id=$1 returning id', [id.legacy])), 0);
    const { rows: [task] } = await session.query('insert into manual_todos(user_id) values ($1) returning id', [id.member]);
    assert.equal(count(await session.query('update manual_todos set project_id=$1 where id=$2 returning id', [id.legacy, task.id])), 1);
    assert.equal(count(await session.query('update manual_todos set project_id=null where id=$1 returning id', [task.id])), 1);
    assert.equal(count(await session.query('delete from manual_todos where id=$1 returning id', [task.id])), 1);
    const result = await session.query('select can_access_project($1,auth.uid()) as household, can_access_project($2,auth.uid()) as org',
      [id.legacy, id.betaProject]);
    assert.deepEqual(result.rows[0], { household: true, org: false });
  });
  const shoppingLock = (projectId) => db.transaction(async session => {
    await session.query("select set_config('request.jwt.claim.sub', $1, true)", [id.member]);
    await session.query('select lock_shopping_project_access($1,$2)', [projectId, id.member]);
  });
  await shoppingLock(id.legacy);
  await assert.rejects(shoppingLock(id.betaProject), /PROJECT_ACCESS_REQUIRED/);
  await asUser(id.personalOwner, async session => {
    const personalProject = randomUUID();
    // The legacy create path issues a minimal insert, then reads the new row.
    await session.query("insert into projects(id,user_id,name) values ($1,$2,'New personal')", [personalProject, id.personalOwner]);
    assert.equal(count(await session.query('select id from projects where id=$1', [personalProject])), 1);
  });
  await assert.rejects(asUser(id.personalOwner, session => session.query(
    "insert into projects(user_id,name) values ($1,'Limit')", [id.personalOwner])), /PROJECT_QUOTA_EXCEEDED:3/);
});

test('cannot convert a project, move a task between workspaces, or use a reserved household name', async () => {
  await assert.rejects(asUser(id.member, session => session.query(
    'update projects set organization_id=null where id=$1', [id.alphaProject])), /PROJECT_ORGANIZATION_IMMUTABLE/);
  await assert.rejects(asUser(id.member, session => session.query(
    'update projects set organization_id=$1 where id=$2', [id.alpha, id.legacy])), /PROJECT_ORGANIZATION_IMMUTABLE/);
  await assert.rejects(asUser(id.member, session => session.query(
    'update manual_todos set project_id=$1 where id=$2', [id.legacy, id.alphaTask])), /TODO_ORGANIZATION_IMMUTABLE/);
  await assert.rejects(asUser(id.member, session => session.query(
    "insert into projects(user_id,organization_id,name) values ($1,$2,' Shopping  List ')", [id.member, id.alpha])), /ORGANIZATION_PROJECT_RESERVED/);
});

async function seedOwnership(owners) {
  const organization = randomUUID();
  await db.query("insert into organizations(id,name) values ($1,'Owner continuity')", [organization]);
  for (const userId of owners) {
    await db.query("insert into organization_members(organization_id,user_id,member_email,role) values ($1,$2,'owner@example.test','owner')",
      [organization, userId]);
  }
  return organization;
}

test('last-owner guard blocks direct, bulk, and auth cascaded removal and allows parent deletion', async () => {
  const temporaryUser = randomUUID();
  await db.query('insert into auth.users(id) values ($1)', [temporaryUser]);
  const organization = await seedOwnership([id.secondOwner, temporaryUser]);
  await assert.rejects(db.query('delete from organization_members where organization_id=$1', [organization]), lastOwner);
  await assert.rejects(db.query("update organization_members set role='admin' where organization_id=$1", [organization]), lastOwner);
  await asUser(null, async session => {
    assert.equal(count(await session.query('delete from organization_members where organization_id=$1 and user_id=$2 returning user_id',
      [organization, id.secondOwner])), 1);
  }, 'service_role');
  await assert.rejects(db.query("update organization_members set role='admin' where organization_id=$1", [organization]), lastOwner);
  await assert.rejects(db.query('delete from organization_members where organization_id=$1', [organization]), lastOwner);
  await assert.rejects(db.query('delete from auth.users where id=$1', [temporaryUser]), lastOwner);
  await db.query("insert into organization_invites(organization_id,member_email,role) values ($1,'invited@example.test','viewer')", [organization]);
  await db.query('delete from organizations where id=$1', [organization]);
  assert.equal(count(await db.query('select * from organization_members where organization_id=$1', [organization])), 0);
  assert.equal(count(await db.query('select * from organization_invites where organization_id=$1', [organization])), 0);
  await db.query('delete from auth.users where id=$1', [temporaryUser]);
});

for (const [isolation, errorCode] of [['read committed', '23514'], ['repeatable read', '40001']]) {
  test(`concurrent removal of two owners under ${isolation} preserves an owner`, { skip: !db.native }, async () => {
    const organization = await seedOwnership([id.owner, id.secondOwner]);
    const first = await db.connection();
    const second = await db.connection();
    let removal;
    try {
      await first.query(`begin isolation level ${isolation}`);
      await second.query(`begin isolation level ${isolation}`);
      await second.query('select id from organizations where id=$1', [organization]);
      const { rows: [{ pid }] } = await second.query('select pg_backend_pid() as pid');
      await first.query("update organization_members set role='admin' where organization_id=$1 and user_id=$2",
        [organization, id.owner]);
      removal = assert.rejects(second.query('delete from organization_members where organization_id=$1 and user_id=$2',
        [organization, id.secondOwner]), { code: errorCode });
      // Attach a handler while the assertion is pending, then verify the
      // second connection reached the lock before releasing the first.
      void removal.catch(() => {});
      let blocked = false;
      for (let retry = 0; retry < 80 && !blocked; retry++) {
        const result = await db.query("select wait_event_type = 'Lock' as blocked from pg_stat_activity where pid=$1", [pid]);
        blocked = result.rows[0].blocked;
        if (!blocked) await delay(20);
      }
      assert.ok(blocked, 'second transaction must wait for the parent row');
      await first.query('commit');
      await removal;
      await second.query('rollback');
      assert.deepEqual((await db.query("select user_id from organization_members where organization_id=$1 and role='owner'",
        [organization])).rows, [{ user_id: id.secondOwner }]);
    } finally {
      await first.query('rollback');
      await removal?.catch(() => {});
      await second.query('rollback');
      await Promise.all([first.close(), second.close()]);
    }
  });
}
