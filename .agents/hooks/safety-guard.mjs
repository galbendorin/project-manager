import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import process from 'node:process';
import { pathToFileURL } from 'node:url';
import { stripSqlComments } from '../../scripts/check-sql-migrations.mjs';

const LEGACY_PATHS = [
  '/Users/doringalben/Documents/New project 2',
  '/tmp/project-manager-publish',
];

const APRIL_15_SQL = 'scripts/sql/2026-04-15_share_meal_planner_with_shopping_list.sql';
const LEGACY_SQL_MUTATION_COMMANDS = new Set([
  'psql',
  'supabase',
  'rm',
  'mv',
  'cp',
  'sed',
  'perl',
  'tee',
]);

const WRITE_TOOLS = new Set([
  'write_file',
  'edit_file',
  'write_to_file',
  'replace_file_content',
]);

const REVOKE_FUNCTION_PATTERN = /\bREVOKE\b[^;]*?\bON\s+FUNCTION\b[^;]*?\bFROM\s+([^;]+)/gi;
const ENV_SECRET_FILE_PATTERN = /(^|\/)\.env($|\.(?!example$|smoke\.example$).*)/i;
const CLIENT_SECRET_KEY_PATTERN = /\b(?:SUPABASE_SERVICE_ROLE_KEY|STRIPE_SECRET_KEY|STRIPE_WEBHOOK_SECRET|WEB_PUSH_VAPID_PRIVATE_KEY|VITE_SUPABASE_SERVICE_ROLE_KEY|VITE_STRIPE_SECRET_KEY|VITE_STRIPE_WEBHOOK_SECRET|VITE_WEB_PUSH_VAPID_PRIVATE_KEY|VITE_PLATFORM_AI_KEY)\b/;

const GIT_GLOBAL_VALUE_FLAGS = new Set([
  '-C',
  '-c',
  '--git-dir',
  '--work-tree',
  '--namespace',
  '--super-prefix',
  '--config-env',
  '--exec-path',
]);

const GIT_PUSH_VALUE_FLAGS = new Set([
  '--repo',
  '--receive-pack',
  '--exec',
  '-o',
  '--push-option',
]);

const normalizePath = (rawPath = '') => String(rawPath || '').replace(/\\/g, '/').trim();

const defaultGetCurrentBranch = (cwd) => {
  try {
    return execFileSync('git', ['rev-parse', '--abbrev-ref', 'HEAD'], {
      cwd: cwd || process.cwd(),
      encoding: 'utf8',
      timeout: 2000,
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
};

/**
 * Split a shell command line into individual command segments separated by
 * unquoted `;`, `&&`, `||`, `|`, `&`, or newlines.
 * @param {string} commandLine
 * @returns {string[]}
 */
export function splitShellSegments(commandLine) {
  const source = String(commandLine || '');
  const segments = [];
  let current = '';
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];
    const next = source[i + 1];

    if (escaped) {
      current += ch;
      escaped = false;
      continue;
    }

    if (inSingle) {
      current += ch;
      if (ch === '\'') inSingle = false;
      continue;
    }

    if (ch === '\\') {
      current += ch;
      escaped = true;
      continue;
    }

    if (inDouble) {
      current += ch;
      if (ch === '"') inDouble = false;
      continue;
    }

    if (ch === '\'') {
      inSingle = true;
      current += ch;
      continue;
    }

    if (ch === '"') {
      inDouble = true;
      current += ch;
      continue;
    }

    if (ch === '\n' || ch === ';') {
      if (current.trim()) segments.push(current.trim());
      current = '';
      continue;
    }

    if ((ch === '&' && next === '&') || (ch === '|' && next === '|')) {
      if (current.trim()) segments.push(current.trim());
      current = '';
      i += 1;
      continue;
    }

    if (ch === '|' || ch === '&') {
      if (current.trim()) segments.push(current.trim());
      current = '';
      continue;
    }

    current += ch;
  }

  if (current.trim()) segments.push(current.trim());
  return segments;
}

/**
 * Tokenize a single shell segment respecting quotes and backslash escapes.
 * @param {string} segment
 * @returns {string[]}
 */
export function tokenizeShellSegment(segment) {
  const source = String(segment || '');
  const tokens = [];
  let current = '';
  let hasToken = false;
  let inSingle = false;
  let inDouble = false;
  let escaped = false;

  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i];

    if (escaped) {
      current += ch;
      hasToken = true;
      escaped = false;
      continue;
    }

    if (inSingle) {
      if (ch === '\'') {
        inSingle = false;
      } else {
        current += ch;
      }
      hasToken = true;
      continue;
    }

    if (ch === '\\') {
      escaped = true;
      hasToken = true;
      continue;
    }

    if (inDouble) {
      if (ch === '"') {
        inDouble = false;
      } else {
        current += ch;
      }
      hasToken = true;
      continue;
    }

    if (ch === '\'') {
      inSingle = true;
      hasToken = true;
      continue;
    }

    if (ch === '"') {
      inDouble = true;
      hasToken = true;
      continue;
    }

    if (/\s/.test(ch)) {
      if (hasToken) {
        tokens.push(current);
        current = '';
        hasToken = false;
      }
      continue;
    }

    current += ch;
    hasToken = true;
  }

  if (hasToken) tokens.push(current);
  return tokens;
}

const targetsMainRefspec = (refspec, currentBranch) => {
  const raw = String(refspec || '').trim();
  if (!raw) return false;
  const cleaned = raw.startsWith('+') ? raw.slice(1) : raw;

  if (cleaned.includes(':')) {
    const dest = cleaned.split(':').slice(1).join(':');
    return dest === 'main' || dest === 'refs/heads/main';
  }

  if (cleaned === 'main' || cleaned === 'refs/heads/main') {
    return true;
  }

  if (cleaned === 'HEAD' && currentBranch === 'main') {
    return true;
  }

  return false;
};

const evaluateGitSegment = (tokens, cwd, getCurrentBranch) => {
  let index = 0;
  let effectiveCwd = cwd;

  while (index < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index])) {
    index += 1;
  }

  while (index < tokens.length && (tokens[index] === 'env' || tokens[index] === 'command')) {
    index += 1;
    while (index < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index])) {
      index += 1;
    }
  }

  const exe = tokens[index];
  if (!exe) return null;

  const baseExe = path.basename(exe);
  if (LEGACY_SQL_MUTATION_COMMANDS.has(baseExe)) {
    if (tokens.slice(index + 1).some((tok) => normalizePath(tok).includes(APRIL_15_SQL))) {
      return {
        decision: 'deny',
        reason: 'Running or mutating scripts/sql/2026-04-15_share_meal_planner_with_shopping_list.sql is blocked by Q08 household guardrails.',
      };
    }
  }

  if (baseExe !== 'git') return null;

  let i = index + 1;
  let subcommand = '';
  while (i < tokens.length) {
    const tok = tokens[i];
    if (tok === '--') {
      i += 1;
      break;
    }
    if (tok === '-C' && i + 1 < tokens.length) {
      effectiveCwd = path.resolve(effectiveCwd || process.cwd(), tokens[i + 1]);
      i += 2;
      continue;
    }
    if (tok.startsWith('-C') && tok.length > 2) {
      effectiveCwd = path.resolve(effectiveCwd || process.cwd(), tok.slice(2));
      i += 1;
      continue;
    }
    if (GIT_GLOBAL_VALUE_FLAGS.has(tok)) {
      i += 2;
      continue;
    }
    if (tok.startsWith('-')) {
      i += 1;
      continue;
    }
    subcommand = tok;
    i += 1;
    break;
  }

  if (!subcommand) return null;
  const subArgs = tokens.slice(i);

  if (subcommand === 'push') {
    const positional = [];
    let hasForce = false;
    let afterDoubleDash = false;

    for (let j = 0; j < subArgs.length; j += 1) {
      const arg = subArgs[j];
      if (!afterDoubleDash && arg === '--') {
        afterDoubleDash = true;
        continue;
      }
      if (!afterDoubleDash && GIT_PUSH_VALUE_FLAGS.has(arg)) {
        j += 1;
        continue;
      }
      if (!afterDoubleDash && arg.startsWith('-')) {
        if (
          arg === '--force'
          || arg === '--force-with-lease'
          || arg.startsWith('--force-with-lease=')
          || (/^-[^-]*f/.test(arg))
        ) {
          hasForce = true;
        }
        continue;
      }
      positional.push(arg);
    }

    const currentBranch = getCurrentBranch(effectiveCwd);
    const refspecs = positional.slice(1);
    const pushesMainExplicitly = (
      refspecs.some((spec) => targetsMainRefspec(spec, currentBranch))
      || (positional.length === 1 && targetsMainRefspec(positional[0], currentBranch))
    );
    const pushesMainImplicitly = refspecs.length === 0 && currentBranch === 'main';

    if (pushesMainExplicitly || pushesMainImplicitly) {
      return {
        decision: 'deny',
        reason: 'Direct git push to main is blocked by PM Workspace guardrails (main auto-deploys to production). Push to a codex/<topic> feature branch and open a PR instead.',
      };
    }

    if (hasForce) {
      return {
        decision: 'force_ask',
        reason: 'Force-pushing a branch requires explicit confirmation.',
      };
    }

    return null;
  }

  if (subcommand === 'reset' && subArgs.includes('--hard')) {
    return {
      decision: 'force_ask',
      reason: 'Destructive git reset --hard requires explicit confirmation (never revert unrelated worktree changes).',
    };
  }

  if (
    subcommand === 'clean'
    && subArgs.some((arg) => arg === '--force' || /^-[^-]*f/.test(arg))
  ) {
    return {
      decision: 'force_ask',
      reason: 'Destructive git clean -f requires explicit confirmation (never discard unrelated worktree changes).',
    };
  }

  if (subcommand === 'checkout' || subcommand === 'restore') {
    const doubleDashIdx = subArgs.indexOf('--');
    const pathCandidates = doubleDashIdx >= 0
      ? subArgs.slice(doubleDashIdx + 1)
      : subArgs.filter((arg) => !arg.startsWith('-'));
    const hasBranchCreate = subArgs.some((arg) => arg === '-b' || arg === '-B');
    if (
      !hasBranchCreate
      && pathCandidates.some((arg) => arg === '.' || arg === './')
    ) {
      return {
        decision: 'force_ask',
        reason: `Destructive git ${subcommand} on "." requires explicit confirmation (never revert unrelated worktree changes).`,
      };
    }
  }

  if (subcommand === 'add') {
    const doubleDashIdx = subArgs.indexOf('--');
    const pathsToAdd = [];
    for (let j = 0; j < subArgs.length; j += 1) {
      if (doubleDashIdx >= 0 && j === doubleDashIdx) continue;
      if (doubleDashIdx < 0 && subArgs[j].startsWith('-')) continue;
      pathsToAdd.push(normalizePath(subArgs[j]));
    }
    if (pathsToAdd.some((candidate) => ENV_SECRET_FILE_PATTERN.test(candidate))) {
      return {
        decision: 'deny',
        reason: 'Staging local secret .env files is blocked. Keep .env / .env.*.local untracked.',
      };
    }
  }

  return null;
};

const evaluateRunCommand = (commandLine, cwd, getCurrentBranch) => {
  const normalizedCommand = String(commandLine || '');
  for (const legacyPath of LEGACY_PATHS) {
    if (normalizedCommand.includes(legacyPath)) {
      return {
        decision: 'deny',
        reason: `Command references legacy folder "${legacyPath}". Always work only inside the active project-manager checkout.`,
      };
    }
  }

  const segments = splitShellSegments(normalizedCommand);
  let pendingForceAsk = null;

  for (const segment of segments) {
    const tokens = tokenizeShellSegment(segment);
    if (tokens.length === 0) continue;

    const verdict = evaluateGitSegment(tokens, cwd, getCurrentBranch);
    if (!verdict) continue;
    if (verdict.decision === 'deny') return verdict;
    if (verdict.decision === 'force_ask' && !pendingForceAsk) {
      pendingForceAsk = verdict;
    }
  }

  return pendingForceAsk || { decision: 'allow' };
};

const evaluateWriteTool = (args) => {
  const rawPath = String(args?.Path ?? args?.TargetFile ?? args?.path ?? '');
  const normalizedPath = normalizePath(rawPath);
  const content = String(
    args?.Content
      ?? args?.CodeContent
      ?? args?.Replacement
      ?? args?.ReplacementContent
      ?? ''
  );

  for (const legacyPath of LEGACY_PATHS) {
    if (normalizedPath.includes(legacyPath)) {
      return {
        decision: 'deny',
        reason: `Writing to legacy folder "${legacyPath}" is blocked. Always work only inside the active project-manager checkout.`,
      };
    }
  }

  if (
    normalizedPath === APRIL_15_SQL
    || normalizedPath.endsWith(`/${APRIL_15_SQL}`)
  ) {
    return {
      decision: 'deny',
      reason: 'Modifying scripts/sql/2026-04-15_share_meal_planner_with_shopping_list.sql is blocked by Q08 household guardrails.',
    };
  }

  if (ENV_SECRET_FILE_PATTERN.test(normalizedPath)) {
    return {
      decision: 'deny',
      reason: 'Writing local secret .env files is blocked; use .env.example / .env.smoke.example or Antigravity credential secrets instead.',
    };
  }

  if (
    /(^|\/)src\//.test(normalizedPath)
    && !/\.test\.[cm]?[jt]sx?$/i.test(normalizedPath)
    && CLIENT_SECRET_KEY_PATTERN.test(content)
  ) {
    return {
      decision: 'deny',
      reason: 'Exposing server-only or VITE_-prefixed secret keys in client source files under src/ is blocked.',
    };
  }

  if (/(^|\/)supabase\/migrations\/[^/]+\.sql$/i.test(normalizedPath)) {
    const uncommented = stripSqlComments(content);
    const executableSql = uncommented.replace(/'(?:''|[^'])*'/g, "''");
    REVOKE_FUNCTION_PATTERN.lastIndex = 0;

    for (const revokeMatch of executableSql.matchAll(REVOKE_FUNCTION_PATTERN)) {
      const roleClause = String(revokeMatch[1] || '');
      const hasPublic = /\bpublic\b/i.test(roleClause);
      if (!hasPublic) continue;

      const hasAnon = /\banon\b/i.test(roleClause);
      const hasAuthenticated = /\bauthenticated\b/i.test(roleClause);
      if (!hasAnon || !hasAuthenticated) {
        return {
          decision: 'deny',
          reason: 'PostgreSQL REVOKE ... ON FUNCTION ... FROM PUBLIC must explicitly revoke from PUBLIC, anon, and authenticated before granting back.',
        };
      }
    }
  }

  if (normalizedPath.startsWith('scripts/sql/') || normalizedPath.includes('/scripts/sql/')) {
    return {
      decision: 'force_ask',
      reason: 'scripts/sql/ is the historical archive; add new migrations to supabase/migrations/<YYYYMMDDHHMMSS>_<slug>.sql instead, or confirm if updating a fixture.',
    };
  }

  return { decision: 'allow' };
};

/**
 * Evaluate a PreToolUse hook payload against PM Workspace guardrails.
 * @param {object} payload
 * @param {{ getCurrentBranch?: (cwd?: string) => string }} [options]
 * @returns {{ decision: 'allow' | 'deny' | 'force_ask', reason?: string }}
 */
export function evaluateHookPayload(payload, { getCurrentBranch = defaultGetCurrentBranch } = {}) {
  try {
    const toolCall = payload?.toolCall || {};
    const toolName = String(toolCall.name || '');
    const args = toolCall.args || {};

    if (toolName === 'run_command') {
      const commandLine = String(args.CommandLine ?? args.command ?? '');
      const cwd = String(args.Cwd ?? payload?.cwd ?? '');
      return evaluateRunCommand(commandLine, cwd, getCurrentBranch);
    }

    if (WRITE_TOOLS.has(toolName)) {
      return evaluateWriteTool(args);
    }

    return { decision: 'allow' };
  } catch {
    return { decision: 'allow' };
  }
}

const main = () => {
  let decision = { decision: 'allow' };
  try {
    const raw = fs.readFileSync(0, 'utf8').trim();
    if (raw) {
      const payload = JSON.parse(raw);
      decision = evaluateHookPayload(payload);
    }
  } catch {
    decision = { decision: 'allow' };
  }
  process.stdout.write(`${JSON.stringify(decision)}\n`);
};

const invokedHref = process.argv[1] ? pathToFileURL(path.resolve(process.argv[1])).href : '';
if (invokedHref === import.meta.url) {
  main();
}
