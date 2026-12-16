#!/usr/bin/env node

import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createClient } from '@supabase/supabase-js';
import { coveredTables } from './household-backup.mjs';

export const WORKSPACE_MANIFEST_FORMAT = 'workspace-tables-v1';
export const DEFAULT_PAGE_SIZE = 1000;

export const SERVER_ONLY_SKIPPED_TABLES = Object.freeze([
  'finance_household_members',
  'shopping_contribution_intents',
  'shopping_contributions',
  'shopping_list_operation_receipts',
]);

const SKIPPED_SET = new Set(['projects', ...SERVER_ONLY_SKIPPED_TABLES]);

export const WORKSPACE_BACKUP_TABLES = Object.freeze(
  Array.from(new Set(coveredTables.filter((table) => table && !SKIPPED_SET.has(table)))).sort()
);

/**
 * Compute hex SHA-256 checksum for a buffer or string.
 */
export function computeSha256(content) {
  return crypto.createHash('sha256').update(content).digest('hex');
}

/**
 * Parse a .env file into a key/value map without mutating process.env.
 */
export function readDotEnv(filePath) {
  if (!fs.existsSync(filePath)) return {};
  const raw = fs.readFileSync(filePath, 'utf8');
  const parsed = {};
  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;
    const eqIndex = trimmed.indexOf('=');
    if (eqIndex <= 0) continue;
    const key = trimmed.slice(0, eqIndex).trim();
    let value = trimmed.slice(eqIndex + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"') && value.length >= 2) ||
      (value.startsWith("'") && value.endsWith("'") && value.length >= 2)
    ) {
      value = value.slice(1, -1);
    }
    parsed[key] = value;
  }
  return parsed;
}

/**
 * Parse CLI flags for workspace table backups.
 */
export function parseWorkspaceBackupArgs(argv = []) {
  let outDir = '';
  let pageSize = DEFAULT_PAGE_SIZE;
  let envFile = '';

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--out-dir') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('Missing value for --out-dir');
      }
      outDir = next;
      i += 1;
    } else if (arg.startsWith('--out-dir=')) {
      outDir = arg.slice('--out-dir='.length);
      if (!outDir) throw new Error('Missing value for --out-dir=');
    } else if (arg === '--page-size') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('Missing value for --page-size');
      }
      pageSize = Number.parseInt(next, 10);
      i += 1;
    } else if (arg.startsWith('--page-size=')) {
      pageSize = Number.parseInt(arg.slice('--page-size='.length), 10);
    } else if (arg === '--env-file') {
      const next = argv[i + 1];
      if (!next || next.startsWith('--')) {
        throw new Error('Missing value for --env-file');
      }
      envFile = next;
      i += 1;
    } else if (arg.startsWith('--env-file=')) {
      envFile = arg.slice('--env-file='.length);
      if (!envFile) throw new Error('Missing value for --env-file=');
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }

  if (!Number.isInteger(pageSize) || pageSize <= 0) {
    throw new Error(`Invalid --page-size: ${pageSize}`);
  }

  if (!outDir) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    outDir = path.resolve(process.cwd(), 'backups', `workspace-${stamp}`);
  } else {
    outDir = path.resolve(outDir);
  }

  return { outDir, pageSize, envFile };
}

/**
 * Determine whether a Supabase/PostgREST error indicates the relation does not exist yet.
 */
export function isMissingRelationError(error) {
  if (!error) return false;
  const code = String(error.code || '').toUpperCase();
  if (code === '42P01' || code === 'PGRST205') {
    return true;
  }
  const message = String(error.message || '');
  return (
    /relation .* does not exist/i.test(message) ||
    /could not find the table .* in the schema cache/i.test(message)
  );
}

/**
 * Fetch all visible rows for a table in paginated chunks and verify exact row count.
 */
export async function fetchAllTableRows(supabase, tableName, { pageSize = DEFAULT_PAGE_SIZE } = {}) {
  if (!Number.isInteger(pageSize) || pageSize <= 0) {
    throw new Error(`Invalid pageSize for ${tableName}: ${pageSize}`);
  }

  const rows = [];
  let expectedCount = null;
  let from = 0;

  while (true) {
    const to = from + pageSize - 1;
    const { data, error, count } = await supabase
      .from(tableName)
      .select('*', { count: 'exact' })
      .range(from, to);

    if (error) {
      if (isMissingRelationError(error)) {
        return {
          table: tableName,
          status: 'missing_relation',
          rowCount: 0,
          expectedCount: 0,
          rows: [],
          errorCode: error.code || null,
          errorMessage: error.message || null,
        };
      }
      throw new Error(
        `Failed exporting table ${tableName} (${error.code || 'unknown'}): ${error.message || String(error)}`
      );
    }

    const batch = Array.isArray(data) ? data : [];
    if (typeof count === 'number') {
      expectedCount = count;
    }
    rows.push(...batch);

    if (batch.length < pageSize) {
      break;
    }
    if (typeof expectedCount === 'number' && rows.length >= expectedCount) {
      break;
    }
    from += pageSize;
  }

  if (expectedCount === null) {
    expectedCount = rows.length;
  }

  if (rows.length !== expectedCount) {
    throw new Error(
      `Row count mismatch for table ${tableName}: fetched ${rows.length} rows, expected ${expectedCount}`
    );
  }

  return {
    table: tableName,
    status: 'exported',
    rowCount: rows.length,
    expectedCount,
    rows,
  };
}

function writeSecureFile(filePath, content) {
  fs.writeFileSync(filePath, content, { encoding: 'utf8', mode: 0o600 });
  fs.chmodSync(filePath, 0o600);
}

/**
 * Write per-table JSON snapshots and a SHA-256 manifest using restrictive permissions.
 */
export function writeWorkspaceBackupBundle({
  outDir,
  results,
  exportedAt = new Date().toISOString(),
  sourceUrl = null,
}) {
  if (!outDir || typeof outDir !== 'string') {
    throw new Error('outDir must be a non-empty path');
  }
  if (!Array.isArray(results)) {
    throw new Error('results must be an array');
  }

  const resolvedOutDir = path.resolve(outDir);
  const tablesDir = path.join(resolvedOutDir, 'tables');
  fs.mkdirSync(resolvedOutDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(resolvedOutDir, 0o700);
  fs.mkdirSync(tablesDir, { recursive: true, mode: 0o700 });
  fs.chmodSync(tablesDir, 0o700);

  const fileEntries = [];
  let exportedTableCount = 0;
  let missingRelationCount = 0;
  let totalRowCount = 0;

  for (const result of results) {
    if (!result?.table || !/^[a-z0-9_]+$/i.test(result.table)) {
      throw new Error(`Invalid table name in backup result: ${result?.table}`);
    }

    const relFile = `tables/${result.table}.json`;
    const absFile = path.join(resolvedOutDir, relFile);
    const rows = Array.isArray(result.rows) ? result.rows : [];
    const status = result.status || 'exported';
    const rowCount = typeof result.rowCount === 'number' ? result.rowCount : rows.length;
    const expectedCount =
      typeof result.expectedCount === 'number' ? result.expectedCount : rowCount;

    const payload = {
      format: WORKSPACE_MANIFEST_FORMAT,
      exportedAt,
      table: result.table,
      status,
      rowCount,
      expectedCount,
      rows,
      ...(result.errorCode ? { errorCode: result.errorCode } : {}),
      ...(result.errorMessage ? { errorMessage: result.errorMessage } : {}),
    };

    const jsonText = `${JSON.stringify(payload, null, 2)}\n`;
    const buffer = Buffer.from(jsonText, 'utf8');
    writeSecureFile(absFile, buffer);

    if (status === 'exported') exportedTableCount += 1;
    else if (status === 'missing_relation') missingRelationCount += 1;
    totalRowCount += rowCount;

    fileEntries.push({
      table: result.table,
      file: relFile,
      status,
      rowCount,
      expectedCount,
      sha256: computeSha256(buffer),
      bytes: buffer.length,
    });
  }

  const manifest = {
    format: WORKSPACE_MANIFEST_FORMAT,
    exportedAt,
    ...(sourceUrl ? { sourceUrl } : {}),
    skippedServerOnlyTables: [...SERVER_ONLY_SKIPPED_TABLES],
    tableCount: fileEntries.length,
    exportedTableCount,
    missingRelationCount,
    totalRowCount,
    files: fileEntries,
  };

  const manifestPath = path.join(resolvedOutDir, 'manifest.json');
  writeSecureFile(manifestPath, `${JSON.stringify(manifest, null, 2)}\n`);

  return {
    outDir: resolvedOutDir,
    manifestPath,
    format: WORKSPACE_MANIFEST_FORMAT,
    tableCount: fileEntries.length,
    exportedTableCount,
    missingRelationCount,
    totalRowCount,
  };
}

function resolveEnvConfig(envFile, env = process.env) {
  const fileEnv = envFile
    ? readDotEnv(path.resolve(envFile))
    : (env === process.env ? readDotEnv(path.resolve(process.cwd(), '.env.local')) : {});
  const getVar = (name, fallbackName) =>
    env[name] ||
    fileEnv[name] ||
    (fallbackName ? env[fallbackName] || fileEnv[fallbackName] : '') ||
    '';

  return {
    supabaseUrl: getVar('VITE_SUPABASE_URL', 'SUPABASE_URL'),
    supabaseAnonKey: getVar('VITE_SUPABASE_ANON_KEY', 'SUPABASE_ANON_KEY'),
    backupEmail: getVar('BACKUP_USER_EMAIL'),
    backupPassword: getVar('BACKUP_USER_PASSWORD'),
  };
}

/**
 * CLI entrypoint for authenticated workspace table backups.
 */
export async function main(
  argv = process.argv.slice(2),
  { createClientImpl = createClient, env = process.env } = {}
) {
  const { outDir, pageSize, envFile } = parseWorkspaceBackupArgs(argv);
  const { supabaseUrl, supabaseAnonKey, backupEmail, backupPassword } = resolveEnvConfig(envFile, env);

  if (!supabaseUrl || !supabaseAnonKey) {
    throw new Error('Missing VITE_SUPABASE_URL or VITE_SUPABASE_ANON_KEY');
  }
  if (!backupEmail || !backupPassword) {
    throw new Error('Missing BACKUP_USER_EMAIL or BACKUP_USER_PASSWORD');
  }

  const supabase = createClientImpl(supabaseUrl, supabaseAnonKey, {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
    },
  });

  const { error: authError } = await supabase.auth.signInWithPassword({
    email: backupEmail,
    password: backupPassword,
  });
  if (authError) {
    throw new Error(`Backup user authentication failed: ${authError.message}`);
  }

  try {
    const results = [];
    for (const table of WORKSPACE_BACKUP_TABLES) {
      const result = await fetchAllTableRows(supabase, table, { pageSize });
      results.push(result);
    }

    const summary = writeWorkspaceBackupBundle({
      outDir,
      results,
      sourceUrl: supabaseUrl,
    });

    console.log(
      `Workspace backup complete: ${summary.exportedTableCount}/${summary.tableCount} tables exported (${summary.totalRowCount} rows, ${summary.missingRelationCount} missing_relation) -> ${summary.outDir}`
    );
    return summary;
  } finally {
    await supabase.auth.signOut({ scope: 'local' }).catch(() => {});
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(`Workspace backup failed: ${error?.message || error}`);
    process.exit(1);
  });
}
