import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_PGLITE_TESTS,
  getDefaultPgliteCacheDir,
} from '../../scripts/run-pglite-tests.mjs';
import {
  getSmokeBrowserCandidates,
  resolveSmokeBrowserPath,
} from '../../scripts/smoke-browser-path.mjs';
import { evaluateHookPayload } from '../../.agents/hooks/safety-guard.mjs';

const repoRoot = process.cwd();

const ALLOWED_ANTIGRAVITY_AGENT_TOOLS = new Set([
  'view_file',
  'run_command',
  'manage_task',
  'send_message',
  'write_to_file',
  'replace_file_content',
  'list_skills',
  'lookup_skill',
  'lookup_skills',
  'get_skill_resources',
]);

const FORBIDDEN_AGENT_TOOLS = new Set([
  'read_file',
  'grep_search',
  'list_dir',
  'find_by_name',
]);

const parseFrontmatter = (markdown, filePath) => {
  const normalized = markdown.replace(/\r\n/g, '\n');
  const match = /^---\n([\s\S]*?)\n---\n/.exec(normalized);
  assert.ok(match, `${filePath} must start with YAML frontmatter`);
  return match[1];
};

const parseToolsFromFrontmatter = (frontmatter, filePath) => {
  const inlineMatch = /^tools:\s*\[([^\]]*)\]/m.exec(frontmatter);
  if (inlineMatch) {
    return inlineMatch[1]
      .split(',')
      .map((item) => item.trim().replace(/^['"]|['"]$/g, ''))
      .filter(Boolean);
  }

  const blockMatch = /^tools:\s*\n((?:\s+-\s+[^\n]+\n?)+)/m.exec(frontmatter);
  assert.ok(blockMatch, `${filePath} must declare a tools list`);
  return blockMatch[1]
    .split('\n')
    .map((line) => line.replace(/^\s*-\s*/, '').trim().replace(/^['"]|['"]$/g, ''))
    .filter(Boolean);
};

test('.agents/environment.json and .agents/hooks.json are valid and well-formed', () => {
  const envConfig = JSON.parse(
    fs.readFileSync(path.join(repoRoot, '.agents', 'environment.json'), 'utf8')
  );
  assert.equal(typeof envConfig.install, 'string');
  assert.match(envConfig.install, /npm ci/);
  assert.match(envConfig.install, /run-pglite-tests\.mjs --install-only/);

  const hooksConfig = JSON.parse(
    fs.readFileSync(path.join(repoRoot, '.agents', 'hooks.json'), 'utf8')
  );
  const guard = hooksConfig['pm-workspace-safety-guard'];
  assert.ok(guard, 'Expected pm-workspace-safety-guard hook entry');
  assert.ok(Array.isArray(guard.PreToolUse) && guard.PreToolUse.length >= 2);

  for (const matcherGroup of guard.PreToolUse) {
    assert.equal(typeof matcherGroup.matcher, 'string');
    assert.ok(Array.isArray(matcherGroup.hooks) && matcherGroup.hooks.length > 0);
    for (const handler of matcherGroup.hooks) {
      assert.equal(handler.type, 'command');
      assert.equal(handler.command, 'node ./hooks/safety-guard.mjs');
    }
  }
});

test('all .agents/agents/*.md files declare valid Antigravity tool names', () => {
  const agentsDir = path.join(repoRoot, '.agents', 'agents');
  const entries = fs.readdirSync(agentsDir).filter((name) => name.endsWith('.md')).sort();
  assert.deepEqual(entries, [
    'browser_debugger.md',
    'design_partner.md',
    'repo_explorer.md',
    'reviewer.md',
  ]);

  for (const entry of entries) {
    const filePath = path.join(agentsDir, entry);
    const content = fs.readFileSync(filePath, 'utf8');
    const frontmatter = parseFrontmatter(content, filePath);

    assert.match(frontmatter, /^name:\s*\S+/m, `${entry} missing name`);
    assert.match(frontmatter, /^description:\s*\S+/m, `${entry} missing description`);
    assert.match(frontmatter, /^subagent:\s*true/m, `${entry} must set subagent: true`);

    if (entry === 'reviewer.md') {
      assert.match(frontmatter, /^model:\s*pro$/m, 'reviewer.md must declare model: pro');
    }

    const tools = parseToolsFromFrontmatter(frontmatter, filePath);
    assert.ok(tools.length > 0, `${entry} must declare at least one tool`);
    for (const tool of tools) {
      assert.ok(
        !FORBIDDEN_AGENT_TOOLS.has(tool),
        `${entry} uses unsupported legacy tool "${tool}"`
      );
      assert.ok(
        ALLOWED_ANTIGRAVITY_AGENT_TOOLS.has(tool),
        `${entry} declares unrecognized tool "${tool}"`
      );
    }
  }
});

test('.coderabbit.yaml configures assertive PR reviews and path instructions', () => {
  const configPath = path.join(repoRoot, '.coderabbit.yaml');
  assert.ok(fs.existsSync(configPath), '.coderabbit.yaml must exist at repository root');
  const lines = fs.readFileSync(configPath, 'utf8').replace(/\r\n/g, '\n').split('\n');
  const reviewsStart = lines.findIndex((line) => /^reviews:\s*$/.test(line));
  assert.ok(reviewsStart >= 0, '.coderabbit.yaml must declare top-level reviews: section');

  const reviewsBlock = [];
  for (let i = reviewsStart + 1; i < lines.length; i += 1) {
    if (/^\S/.test(lines[i])) break;
    reviewsBlock.push(lines[i]);
  }

  assert.ok(
    reviewsBlock.some((line) => /^ {2}profile:\s*assertive\s*$/.test(line)),
    'reviews.profile must be a direct child set to assertive'
  );
  const pathInstructionsIdx = reviewsBlock.findIndex((line) => /^ {2}path_instructions:\s*$/.test(line));
  assert.ok(pathInstructionsIdx >= 0, 'reviews.path_instructions must be a direct child of reviews');

  const instructionPaths = [];
  for (let i = pathInstructionsIdx + 1; i < reviewsBlock.length; i += 1) {
    const line = reviewsBlock[i];
    if (/^ {2}\S/.test(line)) break;
    const pathMatch = /^ {4}-\s*path:\s*["']?([^"']+)["']?\s*$/.exec(line);
    if (pathMatch) instructionPaths.push(pathMatch[1]);
  }
  assert.ok(
    ['src/**', 'api/**', 'supabase/migrations/**', 'scripts/**'].every((p) => instructionPaths.includes(p)),
    `Expected core PM Workspace path_instructions, found: ${instructionPaths.join(', ')}`
  );
});

test('.agents/skills and .codex/skills define identical skills byte-for-byte', () => {
  const agentsSkillsDir = path.join(repoRoot, '.agents', 'skills');
  const codexSkillsDir = path.join(repoRoot, '.codex', 'skills');

  const listSkillDirs = (dir) => fs.readdirSync(dir, { withFileTypes: true })
    .filter((entry) => entry.isDirectory())
    .map((entry) => entry.name)
    .sort();

  const agentSkills = listSkillDirs(agentsSkillsDir);
  const codexSkills = listSkillDirs(codexSkillsDir);

  assert.deepEqual(agentSkills, codexSkills);
  assert.deepEqual(agentSkills, [
    'browser-verify',
    'pr-release-verify',
    'supabase-sql-guard',
    'table-form-ux',
    'ui-polish',
  ]);

  for (const skill of agentSkills) {
    const agentContent = fs.readFileSync(path.join(agentsSkillsDir, skill, 'SKILL.md'), 'utf8');
    const codexContent = fs.readFileSync(path.join(codexSkillsDir, skill, 'SKILL.md'), 'utf8');
    assert.equal(agentContent, codexContent, `Skill "${skill}" drifted between .agents and .codex`);
  }
});

test('run-pglite-tests covers every PGlite test wired into ci.yml and files exist', () => {
  const ciWorkflow = fs.readFileSync(
    path.join(repoRoot, '.github', 'workflows', 'ci.yml'),
    'utf8'
  );

  const ciPgliteMatches = [
    ...ciWorkflow.matchAll(/PGLITE_MODULE=.*?\s+node --test\s+(scripts\/[^\s]+)/g),
  ].map((match) => match[1]);

  assert.ok(ciPgliteMatches.length >= 14);
  for (const testPath of ciPgliteMatches) {
    assert.ok(
      DEFAULT_PGLITE_TESTS.includes(testPath),
      `DEFAULT_PGLITE_TESTS missing CI PGlite test: ${testPath}`
    );
  }

  for (const testPath of DEFAULT_PGLITE_TESTS) {
    assert.ok(
      fs.existsSync(path.join(repoRoot, testPath)),
      `DEFAULT_PGLITE_TESTS references missing file: ${testPath}`
    );
  }

  assert.equal(
    getDefaultPgliteCacheDir({ PMW_PGLITE_CACHE_DIR: '/tmp/custom-pglite' }),
    path.resolve('/tmp/custom-pglite')
  );
});

test('smoke-browser-path prioritizes SMOKE_BROWSER_PATH, Playwright, and OS fallbacks', () => {
  assert.deepEqual(
    getSmokeBrowserCandidates({
      env: { SMOKE_BROWSER_PATH: ' /opt/custom/chrome ' },
      platform: 'linux',
      playwrightExecutablePath: '/pw/chrome',
    }),
    ['/opt/custom/chrome']
  );

  const linuxCandidates = getSmokeBrowserCandidates({
    env: {},
    platform: 'linux',
    playwrightExecutablePath: '/pw/chrome',
  });
  assert.equal(linuxCandidates[0], '/pw/chrome');
  assert.equal(linuxCandidates[1], '/usr/bin/google-chrome');

  const resolvedFallback = resolveSmokeBrowserPath({
    env: {},
    platform: 'linux',
    playwrightExecutablePath: '/missing/pw-chrome',
    canExecute: (candidate) => candidate === '/usr/bin/google-chrome',
  });
  assert.equal(resolvedFallback, '/usr/bin/google-chrome');
});

test('safety-guard hook enforces main push, legacy paths, SQL grants, and secret rules', () => {
  const runCmd = (CommandLine, currentBranch = 'codex/feature') => evaluateHookPayload(
    { toolCall: { name: 'run_command', args: { CommandLine, Cwd: repoRoot } } },
    { getCurrentBranch: () => currentBranch }
  );
  const writeCall = (toolName, Path, Content = '') => evaluateHookPayload({
    toolCall: { name: toolName, args: { Path, Content } },
  });

  // Main push blocks
  assert.equal(runCmd('git push origin main').decision, 'deny');
  assert.equal(runCmd('git push -u origin main').decision, 'deny');
  assert.equal(runCmd('git push origin HEAD:main').decision, 'deny');
  assert.equal(runCmd('git -C /tmp/repo push origin +foo:refs/heads/main').decision, 'deny');
  assert.equal(runCmd('git push', 'main').decision, 'deny');
  assert.equal(runCmd('echo hi && git push origin main').decision, 'deny');

  // Safe git commands & string-literal mentions allowed
  assert.equal(runCmd('git push -u origin codex/feature').decision, 'allow');
  assert.equal(runCmd('git push', 'codex/feature').decision, 'allow');
  assert.equal(runCmd('git pull --ff-only origin main').decision, 'allow');
  assert.equal(runCmd('git checkout -b codex/foo origin/main').decision, 'allow');
  assert.equal(runCmd('git commit -m "Never git push origin main"').decision, 'allow');
  assert.equal(
    runCmd('gh pr create --base main --head codex/foo --body "git push origin main"').decision,
    'allow'
  );

  // Force push & destructive git reset/clean prompt for confirmation
  assert.equal(runCmd('git push --force origin codex/feature').decision, 'force_ask');
  assert.equal(runCmd('git reset --hard').decision, 'force_ask');
  assert.equal(runCmd('git clean -fd').decision, 'force_ask');
  assert.equal(runCmd('git checkout -- .').decision, 'force_ask');

  // Legacy folders denied
  assert.equal(runCmd('ls "/Users/doringalben/Documents/New project 2"').decision, 'deny');
  assert.equal(
    writeCall('write_to_file', '/tmp/project-manager-publish/src/app.js', 'export {}').decision,
    'deny'
  );

  // April 15 household SQL denied on mutation/execution, allowed for read inspection
  assert.equal(
    writeCall('edit_file', 'scripts/sql/2026-04-15_share_meal_planner_with_shopping_list.sql', '--').decision,
    'deny'
  );
  assert.equal(
    runCmd('psql "$DB" -f scripts/sql/2026-04-15_share_meal_planner_with_shopping_list.sql').decision,
    'deny'
  );
  assert.equal(
    runCmd('rg -n "meal" scripts/sql/2026-04-15_share_meal_planner_with_shopping_list.sql').decision,
    'allow'
  );

  // Other scripts/sql/ edits require confirmation
  assert.equal(
    writeCall('replace_file_content', 'scripts/sql/2026-09-30_guard_household_meal_relationships.sql', '--').decision,
    'force_ask'
  );

  // Unsafe REVOKE in supabase/migrations/ denied; explicit PUBLIC, anon, authenticated allowed
  assert.equal(
    writeCall(
      'write_file',
      'supabase/migrations/20261210000000_test.sql',
      'REVOKE EXECUTE ON FUNCTION public.foo() FROM PUBLIC;'
    ).decision,
    'deny'
  );
  assert.equal(
    writeCall(
      'write_file',
      'supabase/migrations/20261210000000_test.sql',
      'REVOKE ALL ON FUNCTION public.foo() FROM PUBLIC, anon, authenticated;'
    ).decision,
    'allow'
  );

  // Secret .env and client secret checks
  assert.equal(runCmd('git add .env.local').decision, 'deny');
  assert.equal(runCmd('git add .env.example').decision, 'allow');
  assert.equal(writeCall('write_file', '.env.smoke.local', 'SMOKE_PASSWORD=secret').decision, 'deny');
  assert.equal(writeCall('write_file', '.env.example', 'VITE_SUPABASE_URL=').decision, 'allow');
  assert.equal(
    writeCall('write_file', 'src/utils/foo.js', 'const k = process.env.SUPABASE_SERVICE_ROLE_KEY;').decision,
    'deny'
  );
  assert.equal(
    writeCall('write_file', 'src/utils/foo.js', 'const k = import.meta.env.VITE_STRIPE_SECRET_KEY;').decision,
    'deny'
  );
  assert.equal(
    writeCall('write_file', 'src/utils/foo.test.js', 'const env = { STRIPE_SECRET_KEY: "test" };').decision,
    'allow'
  );
});

test('safety-guard CLI reads stdin JSON and outputs strict camelCase JSON with exit 0', () => {
  const hookScript = path.join(repoRoot, '.agents', 'hooks', 'safety-guard.mjs');
  const stdout = execFileSync(process.execPath, [hookScript], {
    input: JSON.stringify({
      hookEventName: 'PreToolUse',
      cwd: repoRoot,
      toolCall: {
        id: 'tool-1',
        name: 'run_command',
        args: { CommandLine: 'git push origin main' },
      },
    }),
    encoding: 'utf8',
  });

  const parsed = JSON.parse(stdout);
  assert.equal(parsed.decision, 'deny');
  assert.equal(typeof parsed.reason, 'string');
  assert.match(parsed.reason, /Direct git push to main is blocked/);
});
