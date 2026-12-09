# Agent Setup & Verification Guide (Antigravity + Codex)

PM Workspace keeps all coding-agent rules, skills, subagents, safety hooks, and environment bootstrap inside version control so Antigravity (Remote Agents, App 2.0, CLI, IDE) and Codex operate from a single source of truth.

## Repository Layout

| Path | Purpose | Consumer |
| :--- | :--- | :--- |
| [AGENTS.md](../AGENTS.md) | Always-on workspace standards and permanent safety guardrails | Antigravity + Codex |
| `.agents/rules/pm-workspace-peer-review.md` | Branch hygiene, synthetic browser edge cases, and hosted CI gates | Antigravity + Codex |
| `.agents/environment.json` | Cloud VM bootstrap (`npm ci` + cached PGlite SQL runtime) | Antigravity Remote Agents |
| `.agents/hooks.json` & `.agents/hooks/safety-guard.mjs` | Deterministic `PreToolUse` safety guardrails | Antigravity |
| `.agents/agents/*.md` | Custom subagents (`repo_explorer`, `design_partner`, `reviewer`, `browser_debugger`) using verified Antigravity tools | Antigravity |
| `.agents/skills/*/SKILL.md` | Workspace skills (`browser-verify`, `table-form-ux`, `ui-polish`, `supabase-sql-guard`, `pr-release-verify`) | Antigravity |
| `.codex/config.toml` & `.codex/agents/*.toml` | Codex subagent definitions | Codex |
| `.codex/skills/*/SKILL.md` | Exact byte-for-byte mirror of `.agents/skills/` | Codex |
| [`.nvmrc`](../.nvmrc) | Pinned Node.js major version (`22`) matching GitHub Actions and Vite 8 | Local / CI / Remote |

## Antigravity & Codex Parity

- Workspace skills live in **both** `.agents/skills/` and `.codex/skills/`. Do not keep duplicate user/account-level copies of these workspace skills; edit both repo folders together when updating a skill.
- Automated check [`src/utils/agentSetup.test.js`](../src/utils/agentSetup.test.js) runs in `npm run test:ci` and fails if:
  - `.agents/skills/` and `.codex/skills/` diverge or contain different skill sets,
  - any `.agents/agents/*.md` references unsupported tool names (such as `read_file`, `grep_search`, `list_dir`, or `find_by_name`),
  - `.agents/environment.json` or `.agents/hooks.json` becomes invalid JSON,
  - `scripts/run-pglite-tests.mjs` falls behind the PGlite SQL tests wired into `.github/workflows/ci.yml`,
  - `.agents/hooks/safety-guard.mjs` regresses on any safety rule.

## Verification Commands

Run from the repository root:

```bash
# Unit tests, React hook import guard, SQL migration guard, ESLint, TypeScript check
npm run test:ci

# React component & integration regressions
TZ=Europe/London node --experimental-vm-modules --test scripts/regressions/*.test.mjs

# Isolated PGlite SQL & RLS suite (auto-caches @electric-sql/pglite@0.5.8 outside git)
npm run test:sql

# Isolated synthetic browser smoke (390x844 mobile + 1280x720 desktop)
node --test scripts/shopping-smoke/service.test.mjs
npm run smoke:shopping
SHOPPING_SMOKE_OUTPUT=tmp/shopping-smoke-negative npm run smoke:shopping -- --prove-failure

# Production bundle build
npm run build

# Combined preflight (skip live-URL smoke when .env.smoke.local is absent)
npm run release:preflight -- --skip-smoke
```

Browser smoke scripts auto-detect Playwright Chromium first and fall back to preinstalled Chrome/Chromium executables on Linux (`/usr/bin/google-chrome`, etc.) and macOS unless `SMOKE_BROWSER_PATH` is explicitly set.

## Deterministic Safety Hooks

`.agents/hooks.json` runs `.agents/hooks/safety-guard.mjs` on `PreToolUse` for `run_command` and file write/edit tools (`write_file`, `edit_file`, `write_to_file`, `replace_file_content`):

- **`deny`**: Direct `git push` to `main` (explicit refspecs, `HEAD` while on `main`, or implicit `git push` on `main`), legacy folders (`/Users/doringalben/Documents/New project 2`, `/tmp/project-manager-publish`), modifying or running `scripts/sql/2026-04-15_share_meal_planner_with_shopping_list.sql`, `REVOKE ... ON FUNCTION ... FROM PUBLIC` in `supabase/migrations/*.sql` that omits `anon` or `authenticated`, writing/staging `.env*` secret files (while allowing `.env.example` and `.env.smoke.example`), and placing server-only or `VITE_`-prefixed secrets into non-test `src/` files.
- **`force_ask`**: Force-pushing branches, destructive git worktree resets (`git reset --hard`, `git clean -f`, `git checkout -- .`, `git restore .`), and editing historical files in `scripts/sql/`.

## Optional External Integrations (Opt-In)

By default, remote agents connect only to GitHub (`gh` + git) and work exclusively against isolated local fixtures (`PGlite` and synthetic browser smoke). If you later want live inspection or staging checks:

- **Supabase (read-only / staging)**: Configure a read-only or staging Supabase MCP server in Antigravity **Settings > MCP** (or add project-scoped staging credentials in **Project Settings > Environment**). Never give autonomous agents unguarded production write credentials or run destructive DDL outside `supabase/migrations/`.
- **Vercel (`project-manager-app`)**: Connect Vercel CLI / MCP only if you need live deployment log inspection or Preview env inspection; never commit Vercel or Supabase secrets into `.agents/environment.json`, `.env.example`, or the repo.
- **Authenticated browser smoke (`npm run smoke:local`)**: Provide `SMOKE_BASE_URL`, `SMOKE_EMAIL`, `SMOKE_PASSWORD`, and `SMOKE_PROJECT_NAME` in local `.env.smoke.local` (gitignored) or Antigravity Project Environment variables pointing at a dedicated test account—never commit real credentials.
