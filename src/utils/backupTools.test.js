import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';

import {
  parseVerifyArgs,
  verifyProjectBackupDir,
  verifyWorkspaceBackupDir,
} from '../../scripts/verify-project-backup.mjs';
import {
  SERVER_ONLY_SKIPPED_TABLES,
  WORKSPACE_BACKUP_TABLES,
  WORKSPACE_MANIFEST_FORMAT,
  parseWorkspaceBackupArgs,
  isMissingRelationError,
  fetchAllTableRows,
  writeWorkspaceBackupBundle,
  main as runWorkspaceBackupMain,
} from '../../scripts/backup_workspace_tables.mjs';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const {
  computeSha256,
  parseBackupArgs,
  pruneBackupDirectories,
  writeProjectBackupBundle,
  main: runProjectBackupMain,
} = require('../../scripts/backup_projects.cjs');

test('backup_projects CLI argument parsing supports --out-dir and validates --keep', () => {
  assert.deepEqual(parseBackupArgs([]), { outDir: null, keep: null });
  assert.deepEqual(
    parseBackupArgs(['--out-dir', '/tmp/pmw-out', '--keep', '4']),
    { outDir: '/tmp/pmw-out', keep: 4 },
  );

  assert.deepEqual(
    parseBackupArgs(['--out-dir=/tmp/pmw-out', '--keep=6']),
    { outDir: '/tmp/pmw-out', keep: 6 },
  );

  assert.throws(() => parseBackupArgs(['--out-dir']), /Missing value for --out-dir/);
  assert.throws(() => parseBackupArgs(['--keep', '0']), /positive integer/);
  assert.throws(() => parseBackupArgs(['--keep', 'abc']), /positive integer/);
  assert.throws(() => parseBackupArgs(['--unknown-flag']), /Unknown backup flag/);
});

test('pruneBackupDirectories retains newest N ISO backup directories and preserves logs and pre-restore folders', async () => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'pmw-prune-'));
  try {
    const names = [
      '2026-10-01T03-00-00-000Z',
      '2026-10-08T03-00-00-000Z',
      '2026-10-15T03-00-00-000Z',
      '2026-10-22T03-00-00-000Z',
      '_pre_restore_2026-10-23T01-00-00-000Z',
      'logs',
    ];
    await Promise.all(names.map((name) => mkdir(path.join(root, name), { recursive: true })));

    const result = pruneBackupDirectories(root, 2);
    assert.deepEqual(result.removed, [
      '2026-10-01T03-00-00-000Z',
      '2026-10-08T03-00-00-000Z',
    ]);
    assert.deepEqual(result.kept, [
      '2026-10-15T03-00-00-000Z',
      '2026-10-22T03-00-00-000Z',
    ]);

    const { readdirSync } = await import('node:fs');
    const remaining = readdirSync(root).sort();
    assert.deepEqual(remaining, [
      '2026-10-15T03-00-00-000Z',
      '2026-10-22T03-00-00-000Z',
      '_pre_restore_2026-10-23T01-00-00-000Z',
      'logs',
    ]);
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

test('verifyProjectBackupDir validates manifest, sha256 checksums, project IDs, and blocks tampering or traversal', async () => {
  const backupDir = await mkdtemp(path.join(os.tmpdir(), 'pmw-verify-'));
  try {
    const projectContent = `${JSON.stringify({
      backupMeta: { exportedAt: '2026-11-28T03:00:00.000Z', schema: 'projects-v1' },
      project: { id: 'proj-1', name: 'Household Plan', tasks: [] },
    }, null, 2)}\n`;
    const fileName = 'household-plan__proj-1.json';
    await writeFile(path.join(backupDir, fileName), projectContent, 'utf8');

    const manifest = {
      format: 'projects-v1',
      generatedAt: '2026-11-28T03:00:00.000Z',
      projectCount: 1,
      files: [
        {
          projectId: 'proj-1',
          name: 'Household Plan',
          file: fileName,
          sha256: computeSha256(projectContent),
          updatedAt: '2026-11-28T02:00:00.000Z',
        },
      ],
    };
    await writeFile(path.join(backupDir, 'manifest.json'), JSON.stringify(manifest), 'utf8');

    assert.equal(parseVerifyArgs(['--dir', backupDir]), backupDir);
    assert.equal(parseVerifyArgs([backupDir]), backupDir);

    const ok = await verifyProjectBackupDir(backupDir);
    assert.equal(ok.ok, true);
    assert.equal(ok.fileCount, 1);

    // Tampered file fails SHA-256 verification.
    await writeFile(path.join(backupDir, fileName), `${projectContent}\n`, 'utf8');
    await assert.rejects(() => verifyProjectBackupDir(backupDir), /Checksum mismatch/);

    // Missing checksum in projects-v1 manifest must fail instead of skipping verification.
    await writeFile(path.join(backupDir, fileName), projectContent, 'utf8');
    const missingShaManifest = {
      ...manifest,
      files: [{ ...manifest.files[0], sha256: '' }],
    };
    await writeFile(path.join(backupDir, 'manifest.json'), JSON.stringify(missingShaManifest), 'utf8');
    await assert.rejects(() => verifyProjectBackupDir(backupDir), /Missing or invalid sha256 checksum/);

    // Path traversal rejection.
    const traversalManifest = {
      ...manifest,
      files: [{ ...manifest.files[0], file: '../outside.json' }],
    };
    await writeFile(path.join(backupDir, 'manifest.json'), JSON.stringify(traversalManifest), 'utf8');
    await assert.rejects(() => verifyProjectBackupDir(backupDir), /escapes target directory/);

    // Missing manifest fails.
    await rm(path.join(backupDir, 'manifest.json'));
    await assert.rejects(() => verifyProjectBackupDir(backupDir), /Invalid or missing manifest\.json/);
  } finally {
    await rm(backupDir, { recursive: true, force: true });
  }
});

test('encrypted project backup bundle decrypts, passes checksum verification, and restores into an isolated target', async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), 'pmw-enc-roundtrip-'));
  const sourceDir = path.join(workDir, 'source');
  const recoveredDir = path.join(workDir, 'recovered');
  const archivePath = path.join(workDir, 'pmw-projects-backup.tar.gz.enc');
  const tamperedArchivePath = path.join(workDir, 'pmw-projects-backup.tampered.enc');
  const passphrase = 'fixture-backup-passphrase-for-roundtrip-check';
  const ownerId = '11111111-1111-4111-8111-111111111111';
  const projectRecord = {
    id: '22222222-2222-4222-8222-222222222222',
    name: 'Plan România & Q4 Launch',
    user_id: ownerId,
    organization_id: null,
    tasks: [{ id: 1, title: 'Verify backup restore — ✅', done: true }],
    registers: {
      risks: [{ id: 'r1', title: 'Missing secrets' }],
      issues: [],
      actions: [],
      minutes: [],
      costs: [],
      changes: [],
      comms: [],
    },
    baseline: { version: 1, capturedAt: '2026-11-01T00:00:00.000Z' },
    tracker: [{ id: 't1', status: 'Open' }],
    status_report: { summary: 'All green' },
    version: 3,
    created_at: '2026-11-01T00:00:00.000Z',
    updated_at: '2026-12-06T03:00:00.000Z',
  };

  try {
    const { manifest } = writeProjectBackupBundle([projectRecord], {
      outDir: sourceDir,
      userId: ownerId,
      exportedAt: '2026-12-06T03:00:00.000Z',
    });
    assert.equal(manifest.projectCount, 1);

    await execFileAsync('bash', [
      '-eo',
      'pipefail',
      '-c',
      'tar -czf - -C "$1" . | openssl enc -aes-256-cbc -pbkdf2 -iter 100000 -salt -pass env:BACKUP_ENCRYPTION_PASSPHRASE -out "$2"',
      '--',
      sourceDir,
      archivePath,
    ], {
      env: { ...process.env, BACKUP_ENCRYPTION_PASSPHRASE: passphrase },
    });

    // Wrong passphrase must fail decryption.
    await assert.rejects(() => execFileAsync('bash', [
      '-eo',
      'pipefail',
      '-c',
      'openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 -pass env:BACKUP_ENCRYPTION_PASSPHRASE -in "$1" > /dev/null',
      '--',
      archivePath,
    ], {
      env: { ...process.env, BACKUP_ENCRYPTION_PASSPHRASE: 'wrong-passphrase-fixture' },
    }));

    // Tampered ciphertext must fail verification/extraction.
    const rawCiphertext = await readFile(archivePath);
    const corrupted = Buffer.from(rawCiphertext);
    corrupted[corrupted.length - 1] ^= 0xff;
    await writeFile(tamperedArchivePath, corrupted);
    await assert.rejects(() => execFileAsync('bash', [
      '-eo',
      'pipefail',
      '-c',
      'openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 -pass env:BACKUP_ENCRYPTION_PASSPHRASE -in "$1" | tar -tzf - > /dev/null',
      '--',
      tamperedArchivePath,
    ], {
      env: { ...process.env, BACKUP_ENCRYPTION_PASSPHRASE: passphrase },
    }));

    // Decrypt and extract using the disaster-recovery runbook Playbook A pipeline.
    await mkdir(recoveredDir, { recursive: true, mode: 0o700 });
    await execFileAsync('bash', [
      '-eo',
      'pipefail',
      '-c',
      'openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 -pass env:BACKUP_ENCRYPTION_PASSPHRASE -in "$1" | tar -xzf - -C "$2"',
      '--',
      archivePath,
      recoveredDir,
    ], {
      env: { ...process.env, BACKUP_ENCRYPTION_PASSPHRASE: passphrase },
    });

    const verified = await verifyProjectBackupDir(recoveredDir);
    assert.equal(verified.ok, true);
    assert.equal(verified.fileCount, 1);

    const recoveredManifest = JSON.parse(await readFile(path.join(recoveredDir, 'manifest.json'), 'utf8'));
    const recoveredFilePath = path.join(recoveredDir, recoveredManifest.files[0].file);
    const recoveredPayload = JSON.parse(await readFile(recoveredFilePath, 'utf8'));
    assert.deepEqual(recoveredPayload.project, projectRecord);

    if (process.env.PGLITE_MODULE) {
      const { PGlite } = await import(pathToFileURL(process.env.PGLITE_MODULE).href);
      const db = new PGlite();
      try {
        await db.exec(`
          CREATE TABLE public.projects (
            id uuid PRIMARY KEY,
            name text NOT NULL,
            user_id uuid NOT NULL,
            organization_id uuid,
            tasks jsonb NOT NULL DEFAULT '[]'::jsonb,
            registers jsonb NOT NULL DEFAULT '{}'::jsonb,
            baseline jsonb,
            tracker jsonb NOT NULL DEFAULT '[]'::jsonb,
            status_report jsonb NOT NULL DEFAULT '{}'::jsonb,
            version integer NOT NULL DEFAULT 1,
            updated_at timestamptz NOT NULL
          );
        `);
        await db.query(
          `INSERT INTO public.projects (id, name, user_id, organization_id, tasks, registers, baseline, tracker, status_report, version, updated_at)
           VALUES ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7::jsonb, $8::jsonb, $9::jsonb, $10, $11)`,
          [
            projectRecord.id,
            projectRecord.name,
            ownerId,
            null,
            JSON.stringify([{ id: 99, title: 'Corrupted live edit', done: false }]),
            JSON.stringify({ risks: [], issues: [], actions: [], minutes: [], costs: [], changes: [], comms: [] }),
            null,
            JSON.stringify([]),
            JSON.stringify({ summary: 'Corrupted' }),
            3,
            '2026-12-06T10:00:00.000Z',
          ],
        );

        const restored = recoveredPayload.project;
        const staleUpdate = await db.query(
          `UPDATE public.projects
           SET tasks = $1::jsonb, registers = $2::jsonb, baseline = $3::jsonb, tracker = $4::jsonb, status_report = $5::jsonb, updated_at = $6
           WHERE id = $7 AND user_id = $8 AND version = $9
           RETURNING id`,
          [
            JSON.stringify(restored.tasks || []),
            JSON.stringify(restored.registers || {}),
            restored.baseline ? JSON.stringify(restored.baseline) : null,
            JSON.stringify(restored.tracker || []),
            JSON.stringify(restored.status_report || {}),
            '2026-12-06T11:00:00.000Z',
            restored.id,
            ownerId,
            2,
          ],
        );
        assert.equal(staleUpdate.rows.length, 0);

        const applied = await db.query(
          `UPDATE public.projects
           SET tasks = $1::jsonb, registers = $2::jsonb, baseline = $3::jsonb, tracker = $4::jsonb, status_report = $5::jsonb, updated_at = $6
           WHERE id = $7 AND user_id = $8 AND version = $9
           RETURNING id, tasks, registers, baseline, tracker, status_report`,
          [
            JSON.stringify(restored.tasks || []),
            JSON.stringify(restored.registers || {}),
            restored.baseline ? JSON.stringify(restored.baseline) : null,
            JSON.stringify(restored.tracker || []),
            JSON.stringify(restored.status_report || {}),
            '2026-12-06T11:00:00.000Z',
            restored.id,
            ownerId,
            3,
          ],
        );
        assert.equal(applied.rows.length, 1);
        assert.deepEqual(applied.rows[0].tasks, projectRecord.tasks);
        assert.deepEqual(applied.rows[0].registers, projectRecord.registers);
        assert.deepEqual(applied.rows[0].baseline, projectRecord.baseline);
        assert.deepEqual(applied.rows[0].tracker, projectRecord.tracker);
        assert.deepEqual(applied.rows[0].status_report, projectRecord.status_report);
      } finally {
        await db.close();
      }
    }
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test('WORKSPACE_BACKUP_TABLES covers all 44 readable non-project workspace tables', () => {
  assert.equal(WORKSPACE_BACKUP_TABLES.length, 44);
  assert.equal(WORKSPACE_BACKUP_TABLES.includes('projects'), false);
  for (const skipped of SERVER_ONLY_SKIPPED_TABLES) {
    assert.equal(WORKSPACE_BACKUP_TABLES.includes(skipped), false);
  }
  for (const expectedTable of [
    'manual_todos',
    'task_eisenhower_preferences',
    'task_board_cards',
    'task_card_checklists',
    'meal_library_meals',
    'meal_plan_weeks',
    'weekly_timesheets',
    'time_entries',
    'habit_items',
    'weight_entries',
    'baby_feed_entries',
    'finance_budget_items',
    'profiles',
    'project_members',
    'life_profiles',
    'life_pillars',
    'life_goals',
    'life_task_links',
    'life_inbox_items',
  ]) {
    assert.equal(WORKSPACE_BACKUP_TABLES.includes(expectedTable), true);
  }
});

test('parseWorkspaceBackupArgs parses flags and rejects invalid inputs', () => {
  const parsed = parseWorkspaceBackupArgs(['--out-dir', '/tmp/ws-out', '--page-size=500']);
  assert.equal(parsed.outDir, path.resolve('/tmp/ws-out'));
  assert.equal(parsed.pageSize, 500);

  assert.throws(() => parseWorkspaceBackupArgs(['--out-dir']), /Missing value for --out-dir/);
  assert.throws(() => parseWorkspaceBackupArgs(['--page-size', '0']), /Invalid --page-size/);
  assert.throws(() => parseWorkspaceBackupArgs(['--unknown']), /Unknown argument/);
});

test('fetchAllTableRows paginates, enforces exact count, handles missing_relation, and fails on RLS error', async () => {
  const allRows = [{ id: 1 }, { id: 2 }, { id: 3 }, { id: 4 }, { id: 5 }];
  const ranges = [];
  const paginatedClient = {
    from(table) {
      assert.equal(table, 'manual_todos');
      return {
        select(cols, opts) {
          assert.equal(cols, '*');
          assert.deepEqual(opts, { count: 'exact' });
          return {
            async range(from, to) {
              ranges.push([from, to]);
              return { data: allRows.slice(from, to + 1), error: null, count: allRows.length };
            },
          };
        },
      };
    },
  };

  const exported = await fetchAllTableRows(paginatedClient, 'manual_todos', { pageSize: 2 });
  assert.deepEqual(ranges, [
    [0, 1],
    [2, 3],
    [4, 5],
  ]);
  assert.equal(exported.status, 'exported');
  assert.equal(exported.rowCount, 5);
  assert.equal(exported.expectedCount, 5);
  assert.deepEqual(exported.rows, allRows);

  const countMismatchClient = {
    from() {
      return {
        select() {
          return {
            async range() {
              return { data: [{ id: 1 }], error: null, count: 3 };
            },
          };
        },
      };
    },
  };
  await assert.rejects(
    () => fetchAllTableRows(countMismatchClient, 'manual_todos', { pageSize: 1000 }),
    /Row count mismatch/
  );

  for (const missingErr of [
    { code: '42P01', message: 'relation "public.future_table" does not exist' },
    { code: 'PGRST205', message: "Could not find the table 'public.future_table' in the schema cache" },
  ]) {
    assert.equal(isMissingRelationError(missingErr), true);
    const missingClient = {
      from() {
        return {
          select() {
            return {
              async range() {
                return { data: null, error: missingErr, count: null };
              },
            };
          },
        };
      },
    };
    const missingResult = await fetchAllTableRows(missingClient, 'future_table');
    assert.equal(missingResult.status, 'missing_relation');
    assert.equal(missingResult.rowCount, 0);
    assert.deepEqual(missingResult.rows, []);
  }

  const rlsClient = {
    from() {
      return {
        select() {
          return {
            async range() {
              return {
                data: null,
                error: { code: '42501', message: 'permission denied for table manual_todos' },
                count: null,
              };
            },
          };
        },
      };
    },
  };
  await assert.rejects(() => fetchAllTableRows(rlsClient, 'manual_todos'), /Failed exporting table manual_todos \(42501\)/);
});

test('writeWorkspaceBackupBundle and verifyWorkspaceBackupDir detect tampering and traversal', async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), 'pmw-ws-verify-'));
  const wsDir = path.join(workDir, 'workspace-data');

  try {
    const summary = writeWorkspaceBackupBundle({
      outDir: wsDir,
      exportedAt: '2026-12-08T21:00:00.000Z',
      results: [
        {
          table: 'manual_todos',
          status: 'exported',
          rowCount: 2,
          expectedCount: 2,
          rows: [
            { id: 't1', title: 'Buy milk' },
            { id: 't2', title: 'Book flights' },
          ],
        },
        {
          table: 'baby_profiles',
          status: 'missing_relation',
          rowCount: 0,
          expectedCount: 0,
          rows: [],
          errorCode: 'PGRST205',
        },
      ],
    });

    assert.equal(summary.format, WORKSPACE_MANIFEST_FORMAT);
    assert.equal(summary.tableCount, 2);
    assert.equal(summary.exportedTableCount, 1);
    assert.equal(summary.missingRelationCount, 1);
    assert.equal(summary.totalRowCount, 2);

    const verified = await verifyWorkspaceBackupDir(wsDir);
    assert.equal(verified.ok, true);
    assert.equal(verified.tableCount, 2);
    assert.equal(verified.exportedTableCount, 1);
    assert.equal(verified.missingRelationCount, 1);
    assert.equal(verified.totalRowCount, 2);

    const manifestPath = path.join(wsDir, 'manifest.json');
    const originalManifest = JSON.parse(await readFile(manifestPath, 'utf8'));

    // Tampered table file fails SHA-256 verification.
    const todoFilePath = path.join(wsDir, 'tables/manual_todos.json');
    const originalTodoText = await readFile(todoFilePath, 'utf8');
    await writeFile(todoFilePath, `${originalTodoText} `, 'utf8');
    await assert.rejects(() => verifyWorkspaceBackupDir(wsDir), /Checksum mismatch/);
    await writeFile(todoFilePath, originalTodoText, 'utf8');

    // Path traversal entry fails.
    await writeFile(
      manifestPath,
      JSON.stringify({
        ...originalManifest,
        files: [{ ...originalManifest.files[0], file: '../outside.json' }, originalManifest.files[1]],
      }),
      'utf8'
    );
    await assert.rejects(() => verifyWorkspaceBackupDir(wsDir), /escapes target directory/);

    // Missing manifest fails.
    await rm(manifestPath);
    await assert.rejects(() => verifyWorkspaceBackupDir(wsDir), /Invalid or missing workspace manifest\.json/);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test('encrypted project and workspace backup bundle passes tar+openssl round-trip verification', async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), 'pmw-full-roundtrip-'));
  const sourceDir = path.join(workDir, 'source');
  const recoveredDir = path.join(workDir, 'recovered');
  const archivePath = path.join(workDir, 'pmw-projects-backup.tar.gz.enc');
  const passphrase = 'combined-roundtrip-passphrase';
  const ownerId = '33333333-3333-4333-8333-333333333333';

  try {
    writeProjectBackupBundle(
      [
        {
          id: '44444444-4444-4444-8444-444444444444',
          name: 'Combined Backup Project',
          user_id: ownerId,
          tasks: [],
          registers: {},
        },
      ],
      {
        outDir: sourceDir,
        userId: ownerId,
        exportedAt: '2026-12-08T21:00:00.000Z',
      }
    );

    writeWorkspaceBackupBundle({
      outDir: path.join(sourceDir, 'workspace-data'),
      exportedAt: '2026-12-08T21:00:00.000Z',
      results: [
        {
          table: 'manual_todos',
          status: 'exported',
          rowCount: 1,
          expectedCount: 1,
          rows: [{ id: 'todo-1', title: 'Keep shopping synced' }],
        },
      ],
    });

    await execFileAsync(
      'bash',
      [
        '-eo',
        'pipefail',
        '-c',
        'tar -czf - -C "$1" . | openssl enc -aes-256-cbc -pbkdf2 -iter 100000 -salt -pass env:BACKUP_ENCRYPTION_PASSPHRASE -out "$2"',
        '--',
        sourceDir,
        archivePath,
      ],
      { env: { ...process.env, BACKUP_ENCRYPTION_PASSPHRASE: passphrase } }
    );

    await mkdir(recoveredDir, { recursive: true, mode: 0o700 });
    await execFileAsync(
      'bash',
      [
        '-eo',
        'pipefail',
        '-c',
        'openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 -pass env:BACKUP_ENCRYPTION_PASSPHRASE -in "$1" | tar -xzf - -C "$2"',
        '--',
        archivePath,
        recoveredDir,
      ],
      { env: { ...process.env, BACKUP_ENCRYPTION_PASSPHRASE: passphrase } }
    );

    const verified = await verifyProjectBackupDir(recoveredDir);
    assert.equal(verified.ok, true);
    assert.equal(verified.fileCount, 1);
    assert.deepEqual(verified.workspace, {
      tableCount: 1,
      exportedTableCount: 1,
      missingRelationCount: 0,
      totalRowCount: 1,
    });

    const recoveredTodos = JSON.parse(
      await readFile(path.join(recoveredDir, 'workspace-data', 'tables', 'manual_todos.json'), 'utf8')
    );
    assert.deepEqual(recoveredTodos.rows, [{ id: 'todo-1', title: 'Keep shopping synced' }]);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test('backup_workspace_tables signs out only with local scope on both success and failure', async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), 'pmw-ws-signout-'));
  const env = {
    VITE_SUPABASE_URL: 'https://synthetic-backup.supabase.test',
    VITE_SUPABASE_ANON_KEY: 'synthetic-anon-key',
    BACKUP_USER_EMAIL: 'backup-fixture@example.invalid',
    BACKUP_USER_PASSWORD: 'synthetic-backup-password',
  };

  try {
    const successDir = path.join(workDir, 'success');
    const successSignOutCalls = [];
    let clientOptions = null;

    const summary = await runWorkspaceBackupMain(['--out-dir', successDir], {
      env,
      createClientImpl: (_url, _key, options) => {
        clientOptions = options;
        return {
          auth: {
            signInWithPassword: async () => ({ data: { user: { id: 'owner-1' } }, error: null }),
            signOut: async (signOutOptions) => {
              successSignOutCalls.push(signOutOptions);
              return { error: null };
            },
          },
          from: (table) => ({
            select: () => ({
              range: async () => ({
                data: table === 'manual_todos' ? [{ id: 'todo-1', title: 'Milk' }] : [],
                count: table === 'manual_todos' ? 1 : 0,
                error: null,
              }),
            }),
          }),
        };
      },
    });

    assert.deepEqual(clientOptions, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    assert.deepEqual(successSignOutCalls, [{ scope: 'local' }]);
    const manifest = JSON.parse(await readFile(summary.manifestPath, 'utf8'));
    assert.equal(manifest.totalRowCount, 1);

    const failureDir = path.join(workDir, 'failure');
    const failureSignOutCalls = [];

    await assert.rejects(
      () => runWorkspaceBackupMain(['--out-dir', failureDir], {
        env,
        createClientImpl: () => ({
          auth: {
            signInWithPassword: async () => ({ data: { user: { id: 'owner-1' } }, error: null }),
            signOut: async (signOutOptions) => {
              failureSignOutCalls.push(signOutOptions);
              return { error: null };
            },
          },
          from: () => ({
            select: () => ({
              range: async () => ({
                data: null,
                count: null,
                error: { code: '500', message: 'Synthetic query error' },
              }),
            }),
          }),
        }),
      }),
      /Failed exporting table/
    );

    assert.deepEqual(failureSignOutCalls, [{ scope: 'local' }]);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test('backup_projects signs out only with local scope on both success and fetch failure', async () => {
  const workDir = await mkdtemp(path.join(os.tmpdir(), 'pmw-proj-signout-'));
  const env = {
    VITE_SUPABASE_URL: 'https://synthetic-backup.supabase.test',
    VITE_SUPABASE_ANON_KEY: 'synthetic-anon-key',
    BACKUP_USER_EMAIL: 'backup-fixture@example.invalid',
    BACKUP_USER_PASSWORD: 'synthetic-backup-password',
  };

  try {
    const successDir = path.join(workDir, 'success');
    const successSignOutCalls = [];

    const bundle = await runProjectBackupMain(['--out-dir', successDir], {
      env,
      createClientImpl: () => ({
        auth: {
          signInWithPassword: async () => ({ data: { user: { id: 'owner-1' } }, error: null }),
          signOut: async (signOutOptions) => {
            successSignOutCalls.push(signOutOptions);
            return { error: null };
          },
        },
        from: () => ({
          select: () => ({
            eq: () => ({
              order: async () => ({
                data: [
                  {
                    id: 'proj-1',
                    name: 'Fixture Project',
                    user_id: 'owner-1',
                    tasks: [],
                    registers: {},
                    updated_at: '2026-12-16T00:00:00.000Z',
                  },
                ],
                error: null,
              }),
            }),
          }),
        }),
      }),
    });

    assert.deepEqual(successSignOutCalls, [{ scope: 'local' }]);
    assert.equal(bundle.manifest.projectCount, 1);

    const failureDir = path.join(workDir, 'failure');
    const failureSignOutCalls = [];

    await assert.rejects(
      () => runProjectBackupMain(['--out-dir', failureDir], {
        env,
        createClientImpl: () => ({
          auth: {
            signInWithPassword: async () => ({ data: { user: { id: 'owner-1' } }, error: null }),
            signOut: async (signOutOptions) => {
              failureSignOutCalls.push(signOutOptions);
              return { error: null };
            },
          },
          from: () => ({
            select: () => ({
              eq: () => ({
                order: async () => ({
                  data: null,
                  error: { code: '500', message: 'Synthetic project fetch failure' },
                }),
              }),
            }),
          }),
        }),
      }),
      /Fetch failed/
    );

    assert.deepEqual(failureSignOutCalls, [{ scope: 'local' }]);
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});

test('backup scripts never call global Supabase signOut()', async () => {
  const scriptPaths = [
    path.resolve('scripts/backup_workspace_tables.mjs'),
    path.resolve('scripts/backup_projects.cjs'),
  ];

  for (const scriptPath of scriptPaths) {
    const content = await readFile(scriptPath, 'utf8');
    assert.match(content, /signOut\(\s*\{\s*scope:\s*['"]local['"]\s*\}\s*\)/, `${scriptPath} must call signOut({ scope: 'local' })`);
    assert.doesNotMatch(content, /signOut\(\s*\)/, `${scriptPath} must not call bare signOut() (defaults to global)`);
    assert.doesNotMatch(content, /scope:\s*['"](?:global|others)['"]/, `${scriptPath} must not use global or others signOut scope`);
  }
});

