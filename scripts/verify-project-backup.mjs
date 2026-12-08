#!/usr/bin/env node

import { createHash } from 'node:crypto';
import { readFile, stat } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

export function parseVerifyArgs(argv = []) {
  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (token === '--dir') {
      const target = String(argv[i + 1] || '').trim();
      if (!target) throw new Error('Missing value for --dir');
      return target;
    }
    if (!token.startsWith('--')) {
      return token;
    }
  }
  throw new Error('Usage: node scripts/verify-project-backup.mjs <backup-dir>');
}

async function readVerifiedManifestEntry(resolvedDir, entry, { requireSha256 = false } = {}) {
  const relFile = String(entry?.file || '').trim();
  if (!relFile || path.isAbsolute(relFile)) {
    throw new Error(`Invalid backup entry file path: ${relFile || '<empty>'}`);
  }

  const filePath = path.resolve(resolvedDir, relFile);
  if (path.dirname(filePath) !== resolvedDir && !filePath.startsWith(`${resolvedDir}${path.sep}`)) {
    throw new Error(`Backup entry escapes target directory: ${relFile}`);
  }

  const rawBytes = await readFile(filePath);
  const hasSha = typeof entry.sha256 === 'string' && entry.sha256.length > 0;
  if (requireSha256 && !/^[a-f0-9]{64}$/i.test(String(entry.sha256 || ''))) {
    throw new Error(`Missing or invalid sha256 checksum for ${relFile}`);
  }
  if (hasSha) {
    const actualSha256 = createHash('sha256').update(rawBytes).digest('hex');
    if (actualSha256 !== entry.sha256.toLowerCase()) {
      throw new Error(`Checksum mismatch for ${relFile}`);
    }
  }
  if (Number.isInteger(entry.bytes) && entry.bytes !== rawBytes.length) {
    throw new Error(`Byte size mismatch for ${relFile}`);
  }

  let parsed;
  try {
    parsed = JSON.parse(rawBytes.toString('utf8'));
  } catch (error) {
    throw new Error(`Corrupt JSON in ${relFile}: ${error.message}`);
  }

  return { relFile, parsed };
}

export async function verifyWorkspaceBackupDir(workspaceDir) {
  const resolvedDir = path.resolve(String(workspaceDir || ''));
  const dirStat = await stat(resolvedDir).catch(() => null);
  if (!dirStat?.isDirectory()) {
    throw new Error(`Workspace backup directory not found: ${resolvedDir}`);
  }

  const manifestPath = path.join(resolvedDir, 'manifest.json');
  let manifest;
  try {
    manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  } catch (error) {
    throw new Error(`Invalid or missing workspace manifest.json: ${error.message}`);
  }

  if (manifest?.format !== 'workspace-tables-v1') {
    throw new Error(`Unexpected workspace manifest format: ${manifest?.format || '<missing>'}`);
  }
  if (!Array.isArray(manifest.files)) {
    throw new Error('workspace manifest.json must contain a files array');
  }
  if (!Number.isInteger(manifest.tableCount) || manifest.tableCount !== manifest.files.length) {
    throw new Error(
      `workspace manifest.tableCount (${manifest.tableCount}) does not match files length (${manifest.files.length})`
    );
  }

  let exportedTableCount = 0;
  let missingRelationCount = 0;
  let totalRowCount = 0;

  for (const entry of manifest.files) {
    const { relFile, parsed } = await readVerifiedManifestEntry(resolvedDir, entry, {
      requireSha256: true,
    });

    if (!parsed?.table || parsed.table !== entry.table) {
      throw new Error(`Table name mismatch in ${relFile}`);
    }
    if (!parsed?.status || parsed.status !== entry.status) {
      throw new Error(`Table status mismatch in ${relFile}`);
    }
    if (!Array.isArray(parsed.rows)) {
      throw new Error(`Missing rows array in ${relFile}`);
    }
    if (
      !Number.isInteger(entry.rowCount) ||
      parsed.rowCount !== entry.rowCount ||
      parsed.rows.length !== entry.rowCount
    ) {
      throw new Error(`Row count mismatch in ${relFile}`);
    }

    if (parsed.status === 'exported') exportedTableCount += 1;
    else if (parsed.status === 'missing_relation') missingRelationCount += 1;
    else throw new Error(`Unsupported workspace table status "${parsed.status}" in ${relFile}`);

    totalRowCount += parsed.rows.length;
  }

  if (
    Number.isInteger(manifest.exportedTableCount) &&
    manifest.exportedTableCount !== exportedTableCount
  ) {
    throw new Error(
      `workspace manifest.exportedTableCount (${manifest.exportedTableCount}) does not match verified count (${exportedTableCount})`
    );
  }
  if (Number.isInteger(manifest.totalRowCount) && manifest.totalRowCount !== totalRowCount) {
    throw new Error(
      `workspace manifest.totalRowCount (${manifest.totalRowCount}) does not match verified count (${totalRowCount})`
    );
  }

  return {
    ok: true,
    dir: resolvedDir,
    format: manifest.format,
    tableCount: manifest.files.length,
    exportedTableCount,
    missingRelationCount,
    totalRowCount,
    verifiedAt: new Date().toISOString(),
  };
}

export async function verifyProjectBackupDir(backupDir) {
  const resolvedDir = path.resolve(String(backupDir || ''));
  const dirStat = await stat(resolvedDir).catch(() => null);
  if (!dirStat?.isDirectory()) {
    throw new Error(`Backup directory not found: ${resolvedDir}`);
  }

  const manifestPath = path.join(resolvedDir, 'manifest.json');
  let manifest;
  try {
    manifest = JSON.parse(await readFile(manifestPath, 'utf8'));
  } catch (error) {
    throw new Error(`Invalid or missing manifest.json: ${error.message}`);
  }

  if (!Array.isArray(manifest?.files)) {
    throw new Error('manifest.json must contain a files array');
  }

  const requiresV1Checksums = manifest.format === 'projects-v1';
  if (requiresV1Checksums && !Number.isInteger(manifest.projectCount)) {
    throw new Error('projects-v1 manifest.json must contain an integer projectCount');
  }
  if (Number.isInteger(manifest.projectCount) && manifest.projectCount !== manifest.files.length) {
    throw new Error(`manifest.projectCount (${manifest.projectCount}) does not match files length (${manifest.files.length})`);
  }

  for (const entry of manifest.files) {
    const { relFile, parsed } = await readVerifiedManifestEntry(resolvedDir, entry, {
      requireSha256: requiresV1Checksums,
    });

    if (!parsed?.project?.id || parsed.project.id !== entry.projectId) {
      throw new Error(`Project ID mismatch in ${relFile}`);
    }
    if (typeof parsed.project.name !== 'string' || !parsed.project.name.trim()) {
      throw new Error(`Missing project.name in ${relFile}`);
    }
  }

  const workspaceDir = path.join(resolvedDir, 'workspace-data');
  const workspaceStat = await stat(workspaceDir).catch(() => null);
  let workspaceSummary = null;
  if (workspaceStat?.isDirectory()) {
    const verifiedWorkspace = await verifyWorkspaceBackupDir(workspaceDir);
    workspaceSummary = {
      tableCount: verifiedWorkspace.tableCount,
      exportedTableCount: verifiedWorkspace.exportedTableCount,
      missingRelationCount: verifiedWorkspace.missingRelationCount,
      totalRowCount: verifiedWorkspace.totalRowCount,
    };
  }

  return {
    ok: true,
    dir: resolvedDir,
    format: manifest.format || 'projects-v1',
    fileCount: manifest.files.length,
    ...(workspaceSummary ? { workspace: workspaceSummary } : {}),
    verifiedAt: new Date().toISOString(),
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const targetDir = parseVerifyArgs(process.argv.slice(2));
    const result = await verifyProjectBackupDir(targetDir);
    console.log(JSON.stringify(result));
  } catch (error) {
    console.error(`Backup verification failed: ${error?.message || error}`);
    process.exit(1);
  }
}
