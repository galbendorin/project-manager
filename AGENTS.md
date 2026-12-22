# PM Workspace

## Stack
- Vite + React 18
- Tailwind CSS plus shared product styles in `src/styles/index.css`
- Supabase for auth and app data
- Vercel serverless endpoints in `api/`
- SQL migrations and support scripts in `scripts/`

## Core Commands
- `npm install`
- `npm run dev`
- `npm run build`
- `npm run test:ci`
- `npm run test:sql` (isolated PGlite SQL & RLS suite matching CI)
- `npm run smoke:shopping` (isolated synthetic browser smoke at 390px & 1280px)
- `npm run release:preflight` (full local preflight; pass `--skip-smoke` when live credentials are absent)
- `npm run preview`

## Working Rules
- Search with `rg` and `rg --files`.
- Make narrow, targeted file edits using your workspace edit tools (`replace_file_content` / `write_to_file` in Antigravity, `apply_patch` in Codex).
- Check `git status --short` before staging.
- Never revert or stage unrelated worktree changes.
- Keep changes narrow and task-shaped. Avoid broad refactors unless the request calls for them.
- Treat `main` as production-sensitive. Verify before push.

## Product Standards
- Preserve the established PM Workspace visual language unless the user explicitly asks for a redesign.
- Default to simple, functional interfaces with clear hierarchy.
- Mobile is first-class. Any user-facing UI change must be checked at phone and desktop widths.
- Avoid generic dashboard clutter or decorative cards that do not improve clarity.
- Prefer one primary action per section.
- Keep product copy short, literal, and consistent with nearby screens.

## Table And Form Standards
- Dense screens such as registers, tracker, tasks, and timesheets should optimize for scanning first.
- Prefer clear direct actions over hidden gestures when the action matters.
- Do not shrink desktop tables until they become unreadable on mobile. Provide a mobile fallback layout instead.
- Use color as supporting signal, not the only indicator of state.
- Empty, loading, error, and disabled states should feel intentional, not left over.

## Security And Data Guardrails
- Preserve existing auth and RLS assumptions unless the task explicitly changes them.
- Call out required SQL, Vercel, or Supabase follow-up when code depends on it.
- Never expose service-role or secret keys in client code or `VITE_` variables.

## Verification
- Run `npm run build` before handoff for code changes.
- Run targeted tests when helpers or logic change.
- For UI work, verify desktop and mobile behavior, plus the main happy path and obvious empty state.
- If browser tooling is unavailable, say so explicitly and still do a code-path sanity check.

## Definition Of Done
- Only intended files are staged.
- Build passes.
- Changed flows remain usable on mobile and desktop.
- Copy is concise and coherent with the surrounding UI.
- Risks, assumptions, and manual rollout steps are called out clearly.

## Recommended Agent Flow
- Use `repo_explorer` first when the owning files are not obvious.
- Use `design_partner` before or during larger UI polish work.
- **Mandatory before opening or finalizing any code PR**: Run a cold `reviewer` subagent audit (Antigravity: `Model: "pro"` per `.agents/agents/reviewer.md`; Codex: `gpt-5.4` with `high` reasoning per `.codex/agents/reviewer.toml`) covering all committed and pending/untracked changes (`git diff origin/main` + `git status --short`), fix any valid `P1`/`P2` findings, and re-run the `reviewer` audit after those fixes. Automated PR reviews are also configured via `.coderabbit.yaml` (comment `@coderabbitai review` if skipped on `< 10`-star repos).
- Use `browser_debugger` when a layout or interaction issue needs reproduction evidence.

## Permanent Architecture & Safety Guardrails
1. **Source of Truth**: Always work only inside the active `project-manager` repository checkout (in Antigravity Remote Agents, the attached `galbendorin/project-manager` workspace; on macOS, `/Users/doringalben/Documents/project-manager`). Never use legacy folders (`/Users/doringalben/Documents/New project 2` or `/tmp/project-manager-publish`) for active edits.
2. **Branch Safety**: `main` is live production (Vercel auto-deploys from `main`). Work on `codex/stability` or dedicated feature branches first, verify with `npm run test:ci`, `TZ=Europe/London node --experimental-vm-modules --test scripts/regressions/*.test.mjs`, and `npm run build`, and never revert or stage unrelated worktree changes.
3. **High-Risk Files & Handover Mandates (Nov 15, 2026)**:
   - **Household Authorization (Q08)**: Production Supabase sharing rules evolved beyond `scripts/sql/2026-04-15_share_meal_planner_with_shopping_list.sql` (preserving shared recipes and Shopping access alongside personal Meal Plan writes, Q08 composite FKs in `2026-09-30_guard_household_meal_relationships.sql`, and server-only grants). **NEVER** rerun the old April 15 sharing script or restore older sharing policies.
   - **PostgreSQL Function Grants**: `REVOKE EXECUTE ON FUNCTION ... FROM PUBLIC` does not remove explicit grants to `anon` or `authenticated`. Always explicitly `REVOKE ALL ON FUNCTION ... FROM PUBLIC, anon, authenticated;` before granting back to `authenticated` or `service_role`.
   - **No Silent Destructive Fallbacks**:
     - Shopping `v3` (`apply_shopping_list_add_v3` / `reconcile_shopping_contribution_v1`) must never fall back to `v2` or direct table writes.
     - Recipe editing (`update_meal_recipe_atomic`) must never fall back to delete-then-insert.
     - Task plan promotion (`promote_task_to_project_plan_v1` / `return_task_from_project_plan_v1`) must never bypass reciprocal provenance triggers or trigger a duplicate autosave.
   - **Grocery Batch Compatibility**: Live Supabase `excluded_draft_signatures` is `jsonb`, while the older replacement RPC accepts `text[]`. The client-side fallback in `useMealPlannerData.js` is deliberate—never remove it until DB and client are updated and tested together.
   - **Offline Shopping, IndexedDB & Safari PWA**: Preserve saved drafts, retry IDs, and account boundaries (`AccountAppBoundary.jsx`, `shoppingDraftOwner.js`). Ordinary IndexedDB journal readers must open without pinning version 1 so feature-OFF rollback (`VITE_SHOPPING_DURABLE_CREATES=false`) remains safe. Never instruct users or tests to clear Safari data or reinstall the Home Screen app as a troubleshooting step.
   - `src/components/MealPlannerView.jsx` and `src/hooks/useMealPlannerData.js`: Keep edits surgical; preserve schema fallback logic and run `mealPlanner.test.js` + `shoppingListViewState.test.js`.
   - `src/hooks/projectData/useProjectPersistence.js`: Preserve optimistic locking (`version`) and `directProjectMutations.js` RPC queue behavior.
   - `src/components/mobile/MobileRegisterList.jsx`: Still actively used by `RegisterView.jsx` on mobile viewports—never treat it as dead code.
4. **Vercel Environment & Projects**:
   - The active Vercel project is `project-manager-app` (NOT the legacy `project-manager` project).
   - `PLATFORM_AI_KEY` is set in Production but missing in Preview (`USDA_FDC_API_KEY` is missing in both, falling back to `DEMO_KEY` / starter catalog / DB cache).
   - Production endpoints in `api/` use `strictShared: true` rate limiting (`check_api_rate_limit` RPC). Always flag any new SQL migration in `scripts/sql/` or Vercel environment variable requirement before deployment.
5. **Peer Review & Hosted CI**: Also follow `.agents/rules/pm-workspace-peer-review.md` for branch hygiene, synthetic browser checks, and hosted GitHub Actions CI verification before and after merge. In Antigravity, `.agents/hooks.json` enforces deterministic pre-execution checks for direct pushes to `main`, legacy folders, April 15 household SQL, unsafe PostgreSQL `REVOKE` statements, and client secret leaks (see `docs/agent-setup.md`).
