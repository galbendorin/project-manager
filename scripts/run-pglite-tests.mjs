import { existsSync, mkdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';

export const PGLITE_VERSION = '0.5.8';

export const DEFAULT_PGLITE_TESTS = [
  'scripts/household-backup.test.mjs',
  'scripts/investigations/atomic-recipe-update.test.mjs',
  'scripts/investigations/eisenhower-sql.test.mjs',
  'scripts/investigations/baby-sleep-entries-sql.test.mjs',
  'scripts/investigations/task-plan-promotion-sql.test.mjs',
  'scripts/investigations/task-project-assignment-sql.test.mjs',
  'scripts/investigations/recurring-todo-completion-sql.test.mjs',
  'scripts/investigations/baby-and-habit-child-rls.test.mjs',
  'scripts/investigations/pro-subscription-status.test.mjs',
  'scripts/investigations/server-only-rpc-grants.test.mjs',
  'scripts/investigations/push-subscriptions-rls.test.mjs',
  'scripts/investigations/invite-project-member-verified-sql.test.mjs',
  'scripts/investigations/organizations-rls.test.mjs',
  'scripts/investigations/account-deletion.test.mjs',
  'scripts/investigations/task-reminders-sql.test.mjs',
  'scripts/investigations/personal-access-tokens-sql.test.mjs',
  'scripts/investigations/life-plan-sql.test.mjs',
];

export function getDefaultPgliteCacheDir(env = process.env) {
  const override = String(env?.PMW_PGLITE_CACHE_DIR || '').trim();
  if (override) return path.resolve(override);

  const homeDir = os.homedir();
  const baseDir = homeDir ? path.join(homeDir, '.cache') : os.tmpdir();
  return path.join(baseDir, `pmw-pglite-${PGLITE_VERSION}`);
}

export function ensurePgliteModule({ env = process.env } = {}) {
  const explicitModule = String(env?.PGLITE_MODULE || '').trim();
  if (explicitModule) {
    const resolvedExplicit = path.resolve(explicitModule);
    if (existsSync(resolvedExplicit)) {
      return resolvedExplicit;
    }
    throw new Error(`PGLITE_MODULE path does not exist: ${resolvedExplicit}`);
  }

  const cacheDir = getDefaultPgliteCacheDir(env);
  const moduleEntry = path.join(cacheDir, 'node_modules', '@electric-sql', 'pglite', 'dist', 'index.js');
  if (existsSync(moduleEntry)) {
    return moduleEntry;
  }

  mkdirSync(cacheDir, { recursive: true });
  const npmCommand = process.platform === 'win32' ? 'npm.cmd' : 'npm';
  const install = spawnSync(
    npmCommand,
    ['install', '--prefix', cacheDir, '--no-audit', '--no-fund', '--no-save', `@electric-sql/pglite@${PGLITE_VERSION}`],
    { stdio: 'inherit', env }
  );

  if (install.error) {
    throw install.error;
  }
  if ((install.status ?? 1) !== 0) {
    throw new Error(`Failed to install @electric-sql/pglite@${PGLITE_VERSION} into ${cacheDir} (exit ${install.status}).`);
  }
  if (!existsSync(moduleEntry)) {
    throw new Error(`Installed @electric-sql/pglite@${PGLITE_VERSION}, but entry file is missing at ${moduleEntry}.`);
  }

  return moduleEntry;
}

const main = () => {
  const rawArgs = process.argv.slice(2);
  const installOnly = rawArgs.includes('--install-only');
  const testFiles = rawArgs.filter((arg) => arg && !arg.startsWith('-'));
  const targets = testFiles.length > 0 ? testFiles : DEFAULT_PGLITE_TESTS;

  const pgliteModule = ensurePgliteModule();
  if (installOnly) {
    console.log(`PGlite ${PGLITE_VERSION} ready: ${pgliteModule}`);
    return;
  }

  for (const testFile of targets) {
    console.log(`\n=== Running PGlite SQL suite: ${testFile} ===`);
    const result = spawnSync(process.execPath, ['--test', testFile], {
      stdio: 'inherit',
      env: {
        ...process.env,
        PGLITE_MODULE: pgliteModule,
      },
    });
    if (result.error) {
      throw result.error;
    }
    if ((result.status ?? 1) !== 0) {
      process.exitCode = result.status ?? 1;
      return;
    }
  }
};

const invokedHref = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : '';
if (invokedHref === import.meta.url) {
  main();
}
