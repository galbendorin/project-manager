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
} from '../../scripts/verify-project-backup.mjs';

const execFileAsync = promisify(execFile);
const require = createRequire(import.meta.url);
const {
  computeSha256,
  parseBackupArgs,
  pruneBackupDirectories,
  writeProjectBackupBundle,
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
